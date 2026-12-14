import express from 'express';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { protect, adminOnly } from '../middleware/auth.js';
import {
  WITH_EMAIL, TOTAL_USD, escapeRegex, normEmail, orderEmailOf, pageParams, sortDir, round2,
} from '../services/crm.js';
import { EUR_RATE } from '../services/pricing.js';

// Customers are not a collection: a customer = one normalised email (lowercase, trimmed),
// aggregated from orders (shipping email, else guest email, else linked account) plus the
// customer accounts in `users` (so an account with no order yet still shows up).
// ordersCount / totalSpentUSD count PAID orders only; allOrdersCount counts every order.

const router = express.Router();
router.use(protect, adminOnly);

const NAME_EXPR = (first, last) => ({
  $trim: { input: { $concat: [{ $ifNull: [first, ''] }, ' ', { $ifNull: [last, ''] }] } },
});

const SORTS = {
  lastOrderAt: 'lastOrderAt', firstOrderAt: 'firstOrderAt', totalSpentUSD: 'totalSpentUSD',
  ordersCount: 'ordersCount', name: 'name', email: '_id', country: 'country',
};

function customersPipeline() {
  return [
    { $project: { shippingAddress: 1, guestEmail: 1, user: 1, createdAt: 1, paymentStatus: 1, currency: 1, total: 1 } },
    ...WITH_EMAIL,
    { $match: { email: { $ne: '' } } },
    {
      $project: {
        email: 1,
        at: '$createdAt',
        name: NAME_EXPR('$shippingAddress.firstName', '$shippingAddress.lastName'),
        country: { $ifNull: ['$shippingAddress.country', ''] },
        paid: { $eq: ['$paymentStatus', 'paid'] },
        usd: TOTAL_USD,
        hasUser: { $ne: [{ $ifNull: ['$user', null] }, null] },
        isOrder: { $literal: true },
      },
    },
    {
      $unionWith: {
        coll: 'users',
        pipeline: [
          { $match: { role: { $ne: 'admin' } } },
          {
            $project: {
              email: { $toLower: { $trim: { input: { $ifNull: ['$email', ''] } } } },
              at: { $literal: null },
              name: NAME_EXPR('$firstName', '$lastName'),
              country: { $ifNull: ['$country', ''] },
              paid: { $literal: false },
              usd: { $literal: 0 },
              hasUser: { $literal: true },
              isOrder: { $literal: false },
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: '$email',
        // latest order wins; an account-only customer (at = null) falls back to the account data
        name: { $bottom: { sortBy: { at: 1 }, output: '$name' } },
        country: { $bottom: { sortBy: { at: 1 }, output: '$country' } },
        ordersCount: { $sum: { $cond: ['$paid', 1, 0] } },
        allOrdersCount: { $sum: { $cond: ['$isOrder', 1, 0] } },
        totalSpentUSD: { $sum: { $cond: ['$paid', '$usd', 0] } },
        firstOrderAt: { $min: '$at' },
        lastOrderAt: { $max: '$at' },
        hasAccount: { $max: '$hasUser' },
      },
    },
  ];
}

// GET /api/customers?search=&sort=&dir=&page=&limit=
router.get('/', async (req, res) => {
  try {
    const { limit, page, skip } = pageParams(req.query);
    const sortField = SORTS[req.query.sort] || 'lastOrderAt';
    const dir = req.query.dir ? sortDir(req.query.dir) : (sortField === 'name' || sortField === '_id' ? 1 : -1);

    const pipeline = customersPipeline();
    const search = String(req.query.search || '').trim();
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      pipeline.push({ $match: { $or: [{ _id: rx }, { name: rx }, { country: rx }] } });
    }
    pipeline.push({
      $facet: {
        items: [
          { $sort: { [sortField]: dir, _id: 1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              _id: 0, email: '$_id', name: 1, country: 1, ordersCount: 1, allOrdersCount: 1,
              totalSpentUSD: { $round: ['$totalSpentUSD', 2] }, firstOrderAt: 1, lastOrderAt: 1, hasAccount: 1,
            },
          },
        ],
        total: [{ $count: 'n' }],
      },
    });

    const [out] = await Order.aggregate(pipeline);
    const total = out?.total?.[0]?.n || 0;
    res.json({ items: out?.items || [], total, page, pages: Math.max(Math.ceil(total / limit), 1) });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

// GET /api/customers/:email  — profile + every order of that email
router.get('/:email', async (req, res) => {
  try {
    const email = normEmail(req.params.email);
    if (!email || email.length > 320 || !email.includes('@')) {
      return res.status(400).json({ message: 'Invalid email' });
    }

    const user = await User.findOne({ email }).select('email firstName lastName phone country role createdAt').lean();
    const exact = new RegExp(`^\\s*${escapeRegex(email)}\\s*$`, 'i');
    const or = [{ 'shippingAddress.email': exact }, { guestEmail: exact }];
    if (user) or.push({ user: user._id });

    const raw = await Order.find({ $or: or })
      .sort({ createdAt: -1 })
      .limit(1000)
      .select('-statusHistory -emailLog -__v')
      .lean();
    // Same attribution rule as the list: the order's own email decides; the account link only
    // counts for orders that carry no email at all.
    const orders = raw.filter((o) => {
      const oe = orderEmailOf(o);
      return oe ? oe === email : (user && String(o.user) === String(user._id));
    });

    if (!orders.length && !user) return res.status(404).json({ message: 'Customer not found' });

    const toUsd = (o) => (o.currency === 'EUR' ? (o.total || 0) / EUR_RATE : (o.total || 0));
    const paid = orders.filter((o) => o.paymentStatus === 'paid');
    const totalSpentUSD = round2(paid.reduce((s, o) => s + toUsd(o), 0));
    const latest = orders[0];
    const addr = latest?.shippingAddress || {};
    const name = latest
      ? [addr.firstName, addr.lastName].filter(Boolean).join(' ')
      : [user?.firstName, user?.lastName].filter(Boolean).join(' ');

    res.json({
      customer: {
        email,
        name,
        country: addr.country || user?.country || '',
        phone: addr.phone || user?.phone || '',
        ordersCount: paid.length,
        allOrdersCount: orders.length,
        totalSpentUSD,
        aovUSD: paid.length ? round2(totalSpentUSD / paid.length) : 0,
        firstOrderAt: orders.length ? orders[orders.length - 1].createdAt : null,
        lastOrderAt: latest?.createdAt || null,
        hasAccount: Boolean(user) || orders.some((o) => o.user),
        accountCreatedAt: user?.createdAt || null,
        lastAddress: latest ? {
          firstName: addr.firstName || '', lastName: addr.lastName || '', address: addr.address || '',
          city: addr.city || '', state: addr.state || '', zip: addr.zip || '', country: addr.country || '',
        } : null,
      },
      orders: orders.map((o) => ({ ...o, totalUSD: round2(toUsd(o)) })),
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

export default router;
