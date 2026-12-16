import express from 'express';
import jwt from 'jsonwebtoken';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Coupon from '../models/Coupon.js';
import User from '../models/User.js';
import { protect, adminOnly } from '../middleware/auth.js';
import { getStripe } from '../services/stripe.js';
import { priceOrder, EUR_RATE } from '../services/pricing.js';
import {
  sendConfirmationOnce, sendStatusEmailOnce, sendOrderEmail, renderOrderEmail,
  emailTypeForFulfillment, isAutoEmailEnabled, logSkippedEmail, EMAIL_TYPES,
} from '../services/orderEmail.js';
import { applyOrderUpdate } from '../services/orderStatus.js';
import { pageParams, sortDir } from '../services/crm.js';
import { customerOrderView, CUSTOMER_ORDER_SELECT } from '../services/orderView.js';

const router = express.Router();

// POST /api/orders  (public — place order)
// Prices/totals are recomputed server-side and the payment is verified with
// Stripe before the order is ever marked "paid". Client-sent prices/status are ignored.
router.post('/', async (req, res) => {
  try {
    const {
      items, shippingAddress, couponCode, currency, country,
      guestEmail, stripePaymentIntentId,
    } = req.body;

    // 1. Recompute pricing from the database. Stock was already validated at
    //    create-intent (pre-charge); don't reject a paid order on a stock race —
    //    decrement below may go negative and is reconciled in the admin.
    const priced = await priceOrder({ items, couponCode, country, currency, checkStock: false });

    // One PaymentIntent backs exactly one order — reject replays before any writes.
    if (stripePaymentIntentId && await Order.exists({ stripePaymentIntentId })) {
      return res.status(409).json({ message: 'This payment is already attached to an order' });
    }

    // Resolve the buyer from the Bearer token only — a client-sent userId is
    // ignored (logged-in storefront requests always carry the token via js/api.js,
    // and trusting a bare id would let anyone attach orders to another account).
    let buyerId = null;
    const token = req.headers.authorization?.split(' ')[1];
    if (token) {
      try { buyerId = jwt.verify(token, process.env.JWT_SECRET).id; } catch { /* guest with a stale token */ }
    }
    const shipEmail = typeof shippingAddress?.email === 'string' ? shippingAddress.email.toLowerCase().trim()
                    : typeof guestEmail === 'string' ? guestEmail.toLowerCase().trim() : '';

    // 2. Verify the payment with Stripe before trusting "paid"
    let paymentStatus = 'pending';
    let stripeReceiptUrl = '';
    if (stripePaymentIntentId) {
      const pi = await getStripe().paymentIntents.retrieve(stripePaymentIntentId);
      const expected = Math.round(priced.total * 100);
      const ok = pi
        && pi.status === 'succeeded'
        && pi.currency === priced.currency.toLowerCase()
        && (pi.amount_received ?? pi.amount) >= expected;
      if (!ok) return res.status(400).json({ message: 'Payment could not be verified' });
      paymentStatus = 'paid';
      try {
        if (pi.latest_charge) {
          const ch = await getStripe().charges.retrieve(pi.latest_charge);
          stripeReceiptUrl = ch.receipt_url || '';
        }
      } catch { /* receipt is best-effort */ }
    }

    // Link to an existing account by shipping email — only for verified-paid
    // orders, so an unauthenticated caller can't plant free orders in someone
    // else's history just by knowing their email address.
    if (!buyerId && paymentStatus === 'paid' && shipEmail) {
      const buyer = await User.findOne({ email: shipEmail }).select('_id');
      if (buyer) buyerId = buyer._id;
    }

    // 3. Create the order from server-computed values
    const order = await Order.create({
      items: priced.lineItems,
      shippingAddress,
      couponCode: priced.coupon ? priced.coupon.code : '',
      currency: priced.currency,
      guestEmail: (typeof guestEmail === 'string' ? guestEmail : '') || (buyerId ? '' : shipEmail),
      user: buyerId || null,
      subtotal: priced.subtotal,
      discount: priced.discount,
      shipping: priced.shipping,
      total: priced.total,
      stripePaymentIntentId: stripePaymentIntentId || '',
      stripeReceiptUrl,
      paymentStatus,
      fulfillmentStatus: paymentStatus === 'paid' ? 'processing' : 'unfulfilled',
    });

    // 4. Coupon usage (only if actually applied)
    if (priced.coupon) {
      await Coupon.findByIdAndUpdate(priced.coupon._id, { $inc: { usedCount: 1 } });
    }

    // 5. Decrement stock + bump soldCount atomically per line item
    for (const li of priced.lineItems) {
      await Product.updateOne(
        { _id: li.product },
        { $inc: { soldCount: li.quantity, 'variants.$[v].sizes.$[s].stock': -li.quantity } },
        { arrayFilters: [{ 'v.color': li.color }, { 's.size': li.size }] }
      ).catch(() => {/* variant/size mismatch — soldCount path is best-effort */});
    }

    // 6. Attach to the user's account
    if (buyerId) await User.findByIdAndUpdate(buyerId, { $push: { orders: order._id } });

    // 7. One confirmation email (deduped against the Stripe webhook)
    if (paymentStatus === 'paid') {
      await sendConfirmationOnce(order._id, { receiptUrl: stripeReceiptUrl });
    }

    // Public endpoint — don't echo the linked account id back to the caller
    const out = order.toObject();
    delete out.user;
    res.status(201).json(out);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Server-side sort keys for GET /api/orders (?sort=&dir=asc|desc). Anything else = newest first.
const ORDER_SORTS = {
  createdAt: 'createdAt', total: 'total', orderNumber: 'orderNumber',
  paymentStatus: 'paymentStatus', fulfillmentStatus: 'fulfillmentStatus',
  customer: 'shippingAddress.lastName', email: 'shippingAddress.email',
  country: 'shippingAddress.country', shippedAt: 'shippedAt',
};

// GET /api/orders  (admin)
// ?sort=&dir=&page=&limit=&status=&search=  (+ optional payment=, country=, from=, to=)
// Responds { items, total, page, pages } and, for the current admin UI, the same list as `orders`.
router.get('/', protect, adminOnly, async (req, res) => {
  try {
    const { status, search, payment, country, from, to } = req.query;
    const filter = {};
    if (status) filter.fulfillmentStatus = String(status);
    if (payment) filter.paymentStatus = String(payment);
    if (country) filter['shippingAddress.country'] = String(country);
    if (from || to) {
      filter.createdAt = {};
      const f = from ? new Date(String(from)) : null;
      const t = to ? new Date(String(to)) : null;
      if ((f && Number.isNaN(f.getTime())) || (t && Number.isNaN(t.getTime()))) {
        return res.status(400).json({ message: 'Invalid from/to date' });
      }
      if (f) filter.createdAt.$gte = f;
      // a bare YYYY-MM-DD `to` includes that whole day
      if (t) filter.createdAt.$lt = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? new Date(t.getTime() + 86400000) : t;
    }
    // Free-text lookup so "where is SV-XXXX?" / "what did this customer order?" is one query
    // instead of paging. Escaped — an admin pasting an order number with regex characters in it
    // must not become a pattern.
    if (search && String(search).trim()) {
      const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { orderNumber: rx },
        { guestEmail: rx },
        { 'shippingAddress.email': rx },
        { 'shippingAddress.firstName': rx },
        { 'shippingAddress.lastName': rx },
        { trackingNumber: rx },
      ];
    }
    const { limit, page, skip } = pageParams(req.query);
    const sortField = ORDER_SORTS[req.query.sort] || 'createdAt';
    const dir = req.query.dir ? sortDir(req.query.dir) : -1;
    const [orders, total, [c]] = await Promise.all([
      Order.find(filter)
        .sort({ [sortField]: dir, _id: dir })
        .skip(skip).limit(limit)
        .populate('user', 'email firstName lastName'),
      Order.countDocuments(filter),
      // forma.md F.4: store-wide counters for the badge / "to do" / segments (ignore the list filters)
      Order.aggregate([{
        $group: {
          _id: null,
          unfulfilled: { $sum: { $cond: [{ $and: [{ $eq: ['$fulfillmentStatus', 'unfulfilled'] }, { $eq: ['$paymentStatus', 'paid'] }] }, 1, 0] } },
          processing: { $sum: { $cond: [{ $eq: ['$fulfillmentStatus', 'processing'] }, 1, 0] } },
          shipped: { $sum: { $cond: [{ $eq: ['$fulfillmentStatus', 'shipped'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'failed'] }, 1, 0] } },
        },
      }]),
    ]);
    const counts = { unfulfilled: c?.unfulfilled || 0, processing: c?.processing || 0, shipped: c?.shipped || 0, failed: c?.failed || 0 };
    res.json({ items: orders, orders, total, page, pages: Math.max(Math.ceil(total / limit), 1), counts });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/orders/my  (authenticated user) — customer view only: no timeline, email log, notes,
// Stripe ids or email claims (services/orderView.js is the whitelist).
router.get('/my', protect, async (req, res) => {
  try {
    const orders = await Order.find({ user: req.user._id }).select(CUSTOMER_ORDER_SELECT).sort({ createdAt: -1 });
    res.json({ orders: orders.map(customerOrderView) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/orders/:id  (admin = full document, owner = customer view)
router.get('/:id', protect, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate('user', 'email firstName lastName');
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (req.user.role !== 'admin' && String(order.user?._id) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Access denied' });
    }
    res.json(req.user.role === 'admin' ? order : customerOrderView(order));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PUT /api/orders/:id  (admin — update status)
// Whitelisted: this route must not bypass the fulfill flow or touch money fields.
router.put('/:id', protect, adminOnly, async (req, res) => {
  try {
    const ALLOWED = ['fulfillmentStatus', 'paymentStatus', 'adminNotes', 'notes'];
    const updates = {};
    for (const k of ALLOWED) if (req.body[k] !== undefined) updates[k] = req.body[k];

    // "shipped" must go through /fulfill (tracking + customer email) — allow it
    // here only when the order already has a tracking number.
    if (updates.fulfillmentStatus === 'shipped') {
      const existing = await Order.findById(req.params.id).select('trackingNumber');
      if (!existing) return res.status(404).json({ message: 'Order not found' });
      if (!existing.trackingNumber) {
        return res.status(400).json({ message: 'Use the Fulfill button to ship — it records the AWB and emails the customer.' });
      }
    }

    // Status changes are logged in statusHistory and stamp processingAt/deliveredAt/...
    const by = req.user?.email || 'admin';
    const result = await applyOrderUpdate(req.params.id, updates, by);
    if (!result) return res.status(404).json({ message: 'Order not found' });

    // Automatic customer email for the new fulfillment status (if switched on in Settings).
    // At most once per order and type; the refund email belongs to the Stripe webhook, not here.
    // The shipped email only on the FIRST shipment (see /fulfill, D7).
    let type = result.fulfillmentChanged ? emailTypeForFulfillment(result.order.fulfillmentStatus) : null;
    if (type === 'shipped' && result.before.shippedAt) type = null;
    if (type && req.body.notify === false) {
      // forma.md F.1: the admin switched the email off for this change. Nothing is sent and the
      // claim is NOT used, so a later transition can still email; the log says why nothing went.
      await logSkippedEmail(result.order, type, by, 'not sent: turned off by the admin for this change (notify:false)');
    } else if (type) {
      await sendStatusEmailOnce(result.order._id, type, { by });
    }

    res.json(type ? await Order.findById(result.order._id) : result.order);
  } catch (err) {
    res.status(err.status || 400).json({ message: err.message });
  }
});

// DELETE /api/orders/:id  (admin — remove an order record)
//
// Intended for cleaning up test/junk orders that would otherwise skew revenue and the
// analytics for good. It only removes OUR record: it does NOT refund the customer — money
// is moved in the Stripe dashboard, never here — and the admin UI says so before asking to
// confirm. Stock and soldCount are reversed on a best-effort basis so the catalogue numbers
// stay honest; a junk order with no valid product ref simply has nothing to reverse.
router.delete('/:id', protect, adminOnly, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    for (const li of (order.items || [])) {
      if (!li.product) continue;   // test rows carry an empty product ref
      await Product.updateOne(
        { _id: li.product },
        { $inc: { soldCount: -li.quantity, 'variants.$[v].sizes.$[s].stock': li.quantity } },
        { arrayFilters: [{ 'v.color': li.color }, { 's.size': li.size }] }
      ).catch(() => { /* variant/size may no longer exist — non-fatal */ });
    }

    if (order.user) await User.findByIdAndUpdate(order.user, { $pull: { orders: order._id } }).catch(() => {});
    await Order.deleteOne({ _id: order._id });

    res.json({ message: 'Order deleted', orderNumber: order.orderNumber });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// POST /api/orders/:id/fulfill  (admin — ship order + send AWB email)
router.post('/:id/fulfill', protect, adminOnly, async (req, res) => {
  try {
    const { trackingNumber, trackingCarrier, adminNotes, resendEmail } = req.body;
    if (!trackingNumber || !String(trackingNumber).trim()) {
      return res.status(400).json({ message: 'AWB / tracking number is required' });
    }
    const existing = await Order.findById(req.params.id).select('shippedAt');
    if (!existing) return res.status(404).json({ message: 'Order not found' });

    const updates = {
      trackingNumber: String(trackingNumber).trim(),
      trackingCarrier: typeof trackingCarrier === 'string' ? trackingCarrier.trim().slice(0, 60) : '', // may be typed by hand
      fulfillmentStatus: 'shipped',
    };
    if (adminNotes !== undefined) updates.adminNotes = adminNotes; // don't blank an existing note
    // shippedAt: stamped by applyOrderUpdate only if missing (keeps the original ship date on edits)

    const by = req.user?.email || 'admin';
    const result = await applyOrderUpdate(req.params.id, updates, by);
    if (!result) return res.status(404).json({ message: 'Order not found' });

    // Rule (D7): the automatic shipped email belongs to the FIRST shipment only (shippedAt was empty
    // before this call) and follows emailOnShipped. Any later AWB edit never emails by itself, even
    // if the first one was not emailed (setting off, failure, outbox); the admin sends it with
    // resendEmail: true (or from the email composer).
    let entry = null;
    if (resendEmail === true) {
      entry = await sendOrderEmail(result.order.toObject(), 'shipped', { by });
      if (entry.status === 'sent') {
        await Order.updateOne({ _id: result.order._id }, { $set: { shippingEmailSentAt: new Date() } });
      }
    } else if (!existing.shippedAt && await isAutoEmailEnabled('shipped')) {
      entry = await sendStatusEmailOnce(result.order._id, 'shipped', { by, checkSettings: false });
    }
    const order = await Order.findById(result.order._id);
    if (!entry) return res.json({ order, emailSent: false, emailSkipped: true });

    // emailSent:false means the send FAILED / was not delivered (emailStatus says which:
    // 'failed', or 'skipped' in outbox mode) — the admin UI must surface it.
    res.json({ order, emailSent: entry.status === 'sent', emailStatus: entry.status, emailError: entry.error || '' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// GET /api/orders/:id/email/preview?type=  (admin) — render without sending
// For type=custom, ?subject=&bodyText= are rendered too.
router.get('/:id/email/preview', protect, adminOnly, async (req, res) => {
  try {
    const type = String(req.query.type || 'confirmation');
    if (!EMAIL_TYPES.includes(type)) return res.status(400).json({ message: `Unknown email type: ${type}` });
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ message: 'Order not found' });
    const custom = type === 'custom'
      ? { subject: String(req.query.subject || '').slice(0, 200), bodyText: String(req.query.bodyText || '').slice(0, 5000) }
      : undefined;
    const { subject, html, text } = await renderOrderEmail(order, type, { custom });
    res.json({ subject, html, text });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

// POST /api/orders/:id/email  (admin) — body { type, subject?, bodyText? }
// Manual send (also re-sends a status email). Always logged in emailLog; responds
// { emailLog, entry } where entry.status is 'sent' | 'failed' | 'skipped'.
router.post('/:id/email', protect, adminOnly, async (req, res) => {
  try {
    const type = String(req.body?.type || '');
    if (!EMAIL_TYPES.includes(type)) return res.status(400).json({ message: `Unknown email type: ${type}` });
    let custom;
    if (type === 'custom') {
      const subject = String(req.body.subject || '').trim();
      const bodyText = String(req.body.bodyText || '').trim();
      if (!subject || !bodyText) return res.status(400).json({ message: 'subject and bodyText are required for a custom email' });
      if (subject.length > 200 || bodyText.length > 5000) return res.status(400).json({ message: 'subject max 200, bodyText max 5000 characters' });
      custom = { subject, bodyText };
    }
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ message: 'Order not found' });

    const entry = await sendOrderEmail(order, type, { by: req.user?.email || 'admin', custom });
    const fresh = await Order.findById(order._id).select('emailLog').lean();
    res.json({ emailLog: fresh?.emailLog || [], entry });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

// Orders are stored in the currency they were CHARGED in, so summing `total` across a mixed
// USD/EUR collection produces a meaningless number (a €26.67 order counted as 26.67 "dollars"
// understates it by ~8%). Every revenue figure the CRM shows is therefore reported in USD:
// this stage projects `totalUsd`, and the aggregations sum that instead of `$total`.
// EUR_RATE is imported from pricing.js — the same constant the charge itself uses.
const TO_USD = { $addFields: { totalUsd: { $cond: [{ $eq: ['$currency', 'EUR'] }, { $divide: ['$total', EUR_RATE] }, '$total'] } } };

// GET /api/orders/stats/overview  (admin)
router.get('/stats/overview', protect, adminOnly, async (req, res) => {
  try {
    const [totalOrders, revenue, pending] = await Promise.all([
      Order.countDocuments(),
      Order.aggregate([TO_USD, { $group: { _id: null, total: { $sum: '$totalUsd' } } }]),
      Order.countDocuments({ fulfillmentStatus: 'unfulfilled' })
    ]);
    res.json({
      totalOrders,
      revenue: revenue[0]?.total || 0,
      pendingOrders: pending
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/orders/stats/dashboard  (admin) — real metrics (no fabricated numbers)
router.get('/stats/dashboard', protect, adminOnly, async (req, res) => {
  try {
    const start = new Date();
    start.setMonth(start.getMonth() - 11);
    start.setDate(1); start.setHours(0, 0, 0, 0);

    const [totalOrders, pendingOrders, paidAgg, monthlyAgg, countryAgg, topProduct, totalCustomers, perUser] =
      await Promise.all([
        Order.countDocuments(),
        Order.countDocuments({ fulfillmentStatus: 'unfulfilled' }),
        Order.aggregate([
          { $match: { paymentStatus: 'paid' } },
          TO_USD,
          { $group: { _id: null, revenue: { $sum: '$totalUsd' }, count: { $sum: 1 } } },
        ]),
        Order.aggregate([
          { $match: { paymentStatus: 'paid', createdAt: { $gte: start } } },
          TO_USD,
          { $group: { _id: { y: { $year: '$createdAt' }, m: { $month: '$createdAt' } }, revenue: { $sum: '$totalUsd' } } },
        ]),
        Order.aggregate([
          { $match: { 'shippingAddress.country': { $nin: [null, ''] } } },
          { $group: { _id: '$shippingAddress.country', count: { $sum: 1 } } },
          { $sort: { count: -1 } }, { $limit: 1 },
        ]),
        Product.findOne().sort({ soldCount: -1 }).select('name soldCount'),
        User.countDocuments({ role: 'customer' }),
        Order.aggregate([
          { $match: { user: { $ne: null } } },
          { $group: { _id: '$user', n: { $sum: 1 } } },
        ]),
      ]);

    const revenue = paidAgg[0]?.revenue || 0;
    const paidOrders = paidAgg[0]?.count || 0;

    // Continuous 12-month revenue series (fill gaps with 0)
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const series = [];
    const cursor = new Date(start);
    for (let i = 0; i < 12; i++) {
      const y = cursor.getFullYear(), m = cursor.getMonth() + 1;
      const hit = monthlyAgg.find(a => a._id.y === y && a._id.m === m);
      series.push({ label: months[m - 1], revenue: Math.round(hit?.revenue || 0) });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    const returningCount = perUser.filter(u => u.n > 1).length;
    const returningRate = perUser.length ? Math.round((returningCount / perUser.length) * 100) : 0;

    res.json({
      totalOrders,
      pendingOrders,
      revenue,
      paidOrders,
      avgOrderValue: paidOrders ? +(revenue / paidOrders).toFixed(2) : 0,
      monthly: series,
      topCountry: countryAgg[0] ? { country: countryAgg[0]._id, count: countryAgg[0].count } : null,
      topProduct: topProduct ? { name: topProduct.name, soldCount: topProduct.soldCount } : null,
      totalCustomers,
      returningRate,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/orders/stats/analytics?days=30  (admin) — rich analytics (Phase 1: from Orders/Products)
router.get('/stats/analytics', protect, adminOnly, async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    const DAY = 86400000;
    const now = new Date();
    const from = new Date(now.getTime() - days * DAY);
    const prevFrom = new Date(now.getTime() - 2 * days * DAY);
    const paidIn = (a, b) => ({ paymentStatus: 'paid', createdAt: { $gte: a, $lt: b } });
    const period = (a, b) => Order.aggregate([{ $match: paidIn(a, b) }, TO_USD, { $group: { _id: null, revenue: { $sum: '$totalUsd' }, orders: { $sum: 1 } } }]);
    const itemsAgg = (sortField) => Order.aggregate([
      { $match: paidIn(from, now) }, { $unwind: '$items' },
      { $group: { _id: '$items.name', units: { $sum: '$items.quantity' }, revenue: { $sum: { $multiply: ['$items.price', '$items.quantity'] } } } },
      { $sort: { [sortField]: -1 } }, { $limit: 8 },
    ]);
    const variantAgg = (field) => Order.aggregate([
      { $match: paidIn(from, now) }, { $unwind: '$items' },
      { $group: { _id: `$items.${field}`, units: { $sum: '$items.quantity' } } }, { $sort: { units: -1 } },
    ]);

    const [cur, prev, curAll, prevAll, curRef, prevRef, series, topSold, topRevenue, mostViewed, byCountry, byCurrency, coupons, colors, sizes, custCur, custPrev] = await Promise.all([
      period(from, now), period(prevFrom, from),
      Order.countDocuments({ createdAt: { $gte: from, $lt: now } }),
      Order.countDocuments({ createdAt: { $gte: prevFrom, $lt: from } }),
      Order.countDocuments({ paymentStatus: 'refunded', createdAt: { $gte: from, $lt: now } }),
      Order.countDocuments({ paymentStatus: 'refunded', createdAt: { $gte: prevFrom, $lt: from } }),
      Order.aggregate([{ $match: paidIn(from, now) }, TO_USD, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, revenue: { $sum: '$totalUsd' } } }]),
      itemsAgg('units'), itemsAgg('revenue'),
      Product.find().sort({ viewCount: -1 }).limit(8).select('name viewCount soldCount').lean(),
      Order.aggregate([{ $match: { ...paidIn(from, now), 'shippingAddress.country': { $nin: [null, ''] } } }, TO_USD, { $group: { _id: '$shippingAddress.country', revenue: { $sum: '$totalUsd' }, orders: { $sum: 1 } } }, { $sort: { revenue: -1 } }, { $limit: 8 }]),
      Order.aggregate([{ $match: paidIn(from, now) }, { $group: { _id: '$currency', revenue: { $sum: '$total' }, orders: { $sum: 1 } } }]),
      Order.aggregate([{ $match: { ...paidIn(from, now), couponCode: { $nin: [null, ''] } } }, TO_USD, { $group: { _id: '$couponCode', uses: { $sum: 1 }, revenue: { $sum: '$totalUsd' }, discount: { $sum: '$discount' } } }, { $sort: { uses: -1 } }, { $limit: 8 }]),
      variantAgg('color'), variantAgg('size'),
      Order.distinct('user', paidIn(from, now)), Order.distinct('user', paidIn(prevFrom, from)),
    ]);

    const cRev = cur[0]?.revenue || 0, cOrd = cur[0]?.orders || 0, pRev = prev[0]?.revenue || 0, pOrd = prev[0]?.orders || 0;
    const pct = (c, p) => p > 0 ? +(((c - p) / p) * 100).toFixed(1) : (c > 0 ? 100 : 0);
    const aov = cOrd ? +(cRev / cOrd).toFixed(2) : 0, pAov = pOrd ? +(pRev / pOrd).toFixed(2) : 0;
    const refRate = curAll ? +((curRef / curAll) * 100).toFixed(1) : 0, pRefRate = prevAll ? +((prevRef / prevAll) * 100).toFixed(1) : 0;
    const custN = custCur.filter(Boolean).length, pCustN = custPrev.filter(Boolean).length;

    const smap = Object.fromEntries(series.map(s => [s._id, s.revenue]));
    const revenueSeries = [];
    for (let i = days - 1; i >= 0; i--) {
      const key = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
      revenueSeries.push({ date: key, revenue: Math.round((smap[key] || 0) * 100) / 100 });
    }

    res.json({
      range: { days, from, to: now },
      currency: byCurrency.sort((a, b) => b.revenue - a.revenue)[0]?._id || 'USD',
      kpis: {
        revenue: { value: +cRev.toFixed(2), deltaPct: pct(cRev, pRev) },
        orders: { value: cOrd, deltaPct: pct(cOrd, pOrd) },
        aov: { value: aov, deltaPct: pct(aov, pAov) },
        customers: { value: custN, deltaPct: pct(custN, pCustN) },
        refundRate: { value: refRate, deltaPct: +(refRate - pRefRate).toFixed(1) },
      },
      revenueSeries,
      topSold: topSold.map(t => ({ name: t._id, units: t.units, revenue: +t.revenue.toFixed(2) })),
      topRevenue: topRevenue.map(t => ({ name: t._id, units: t.units, revenue: +t.revenue.toFixed(2) })),
      mostViewed: mostViewed.map(p => ({ name: p.name, views: p.viewCount || 0, sold: p.soldCount || 0, viewToSale: p.viewCount ? +(((p.soldCount || 0) / p.viewCount) * 100).toFixed(1) : 0 })),
      byCountry: byCountry.map(c => ({ country: c._id, revenue: +c.revenue.toFixed(2), orders: c.orders })),
      byCurrency: byCurrency.map(c => ({ currency: c._id, revenue: +c.revenue.toFixed(2), orders: c.orders })),
      coupons: coupons.map(c => ({ code: c._id, uses: c.uses, revenue: +c.revenue.toFixed(2), discount: +c.discount.toFixed(2) })),
      variants: {
        colors: colors.filter(c => c._id).map(c => ({ name: c._id, units: c.units })),
        sizes: sizes.filter(c => c._id).map(c => ({ name: c._id, units: c.units })),
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
