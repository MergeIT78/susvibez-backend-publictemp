import express from 'express';
import Order from '../models/Order.js';
import { protect, adminOnly } from '../middleware/auth.js';
import { WITH_EMAIL, TOTAL_USD, usdOf, parseRange, round2 } from '../services/crm.js';
import { absoluteImage } from '../services/orderEmail.js';

// CRM statistics. Money is always USD (EUR orders / EUR_RATE from pricing.js, same as the charge).
// Revenue = PAID orders (refunded ones excluded), bucketed by createdAt, in UTC.
// Each route runs 2 aggregations in total (the old /orders/stats/analytics fired ~17).

const router = express.Router();
router.use(protect, adminOnly);

const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

/** New vs returning among customers with a paid order in [from, to): "new" = first paid order ever is in range. */
async function customerSplit(from, to) {
  const [r] = await Order.aggregate([
    { $match: { paymentStatus: 'paid', createdAt: { $lt: to } } },
    { $project: { shippingAddress: 1, guestEmail: 1, user: 1, createdAt: 1, currency: 1, total: 1 } },
    ...WITH_EMAIL,
    { $match: { email: { $ne: '' } } },
    {
      $group: {
        _id: '$email',
        first: { $min: '$createdAt' },
        inRange: { $max: { $gte: ['$createdAt', from] } },
        revenue: { $sum: { $cond: [{ $gte: ['$createdAt', from] }, TOTAL_USD, 0] } },
      },
    },
    { $match: { inRange: true } },
    { $set: { isNew: { $gte: ['$first', from] } } },
    {
      $group: {
        _id: null,
        customers: { $sum: 1 },
        newCustomers: { $sum: { $cond: ['$isNew', 1, 0] } },
        newRevenue: { $sum: { $cond: ['$isNew', '$revenue', 0] } },
        returningRevenue: { $sum: { $cond: ['$isNew', 0, '$revenue'] } },
      },
    },
  ]);
  const customers = r?.customers || 0;
  const newCustomers = r?.newCustomers || 0;
  return {
    customers,
    newCustomers,
    returningCustomers: customers - newCustomers,
    newRevenueUSD: round2(r?.newRevenue),
    returningRevenueUSD: round2(r?.returningRevenue),
  };
}

/** KPIs for [from, to). */
async function overviewFor(from, to) {
  const [[f], split] = await Promise.all([
    Order.aggregate([
      { $match: { createdAt: { $gte: from, $lt: to } } },
      {
        $facet: {
          paid: [
            { $match: { paymentStatus: 'paid' } },
            { $group: { _id: null, revenue: { $sum: TOTAL_USD }, orders: { $sum: 1 } } },
          ],
          // rates are over orders that were actually paid at some point (paid + refunded)
          rates: [
            { $match: { paymentStatus: { $in: ['paid', 'refunded'] } } },
            {
              $group: {
                _id: null,
                n: { $sum: 1 },
                refunded: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'refunded'] }, 1, 0] } },
                cancelled: { $sum: { $cond: [{ $eq: ['$fulfillmentStatus', 'cancelled'] }, 1, 0] } },
              },
            },
          ],
        },
      },
    ]),
    customerSplit(from, to),
  ]);
  const revenueUSD = round2(f?.paid?.[0]?.revenue);
  const orders = f?.paid?.[0]?.orders || 0;
  const rates = f?.rates?.[0] || { n: 0, refunded: 0, cancelled: 0 };
  return {
    revenueUSD,
    orders,
    aovUSD: orders ? round2(revenueUSD / orders) : 0,
    customers: split.customers,
    newCustomers: split.newCustomers,
    returningCustomers: split.returningCustomers,
    refundRate: pct(rates.refunded, rates.n), // percent, 1 decimal
    cancelRate: pct(rates.cancelled, rates.n), // percent, 1 decimal
  };
}

// Keys that get a relative change vs the previous period (forma.md F.3).
const CHANGE_KEYS = ['revenueUSD', 'orders', 'aovUSD', 'customers', 'newCustomers', 'cancelRate', 'refundRate'];

// GET /api/stats/overview?from=&to=
// Also returns `previous` (same KPIs for the period of the same length right before `from`) and
// `change` = (current - previous) / previous as a fraction (0.12 = +12%), null when previous is 0.
// Only reads stored totals (in USD, as above); nothing about an order's money is recalculated.
router.get('/overview', async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));
    const [cur, previous] = await Promise.all([overviewFor(from, to), overviewFor(prevFrom, from)]);
    const change = {};
    for (const k of CHANGE_KEYS) change[k] = previous[k] ? (cur[k] - previous[k]) / previous[k] : null;
    res.json({ range: { from, to }, ...cur, previous: { range: { from: prevFrom, to: from }, ...previous }, change });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

const UNITS = { day: 'day', week: 'week', month: 'month' };

function bucketStart(d, unit) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (unit === 'week') x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); // back to Monday
  if (unit === 'month') x.setUTCDate(1);
  return x;
}
function nextBucket(d, unit) {
  const x = new Date(d);
  if (unit === 'day') x.setUTCDate(x.getUTCDate() + 1);
  else if (unit === 'week') x.setUTCDate(x.getUTCDate() + 7);
  else x.setUTCMonth(x.getUTCMonth() + 1);
  return x;
}

// GET /api/stats/analytics?from=&to=&granularity=day|week|month
router.get('/analytics', async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    const unit = UNITS[req.query.granularity] || 'day';
    const itemUsd = usdOf({ $multiply: [{ $ifNull: ['$items.price', 0] }, { $ifNull: ['$items.quantity', 0] }] });
    const variant = (field) => [
      { $unwind: '$items' },
      { $match: { [`items.${field}`]: { $nin: [null, ''] } } },
      { $group: { _id: `$items.${field}`, units: { $sum: '$items.quantity' } } },
      { $sort: { units: -1, _id: 1 } },
      { $limit: 20 },
    ];

    const [[f], split] = await Promise.all([
      Order.aggregate([
        { $match: { paymentStatus: 'paid', createdAt: { $gte: from, $lt: to } } },
        {
          $facet: {
            series: [
              { $group: { _id: { $dateTrunc: { date: '$createdAt', unit, startOfWeek: 'monday', timezone: 'UTC' } }, revenue: { $sum: TOTAL_USD }, orders: { $sum: 1 } } },
            ],
            topProducts: [
              { $unwind: '$items' },
              { $group: { _id: { $ifNull: ['$items.product', '$items.name'] }, name: { $last: '$items.name' }, image: { $last: '$items.image' }, units: { $sum: '$items.quantity' }, revenue: { $sum: itemUsd } } },
              { $sort: { revenue: -1, units: -1 } },
              { $limit: 10 },
            ],
            colors: variant('color'),
            sizes: variant('size'),
            countries: [
              { $group: { _id: { $ifNull: ['$shippingAddress.country', ''] }, revenue: { $sum: TOTAL_USD }, orders: { $sum: 1 } } },
              { $sort: { revenue: -1 } },
              { $limit: 20 },
            ],
            coupons: [
              { $match: { couponCode: { $nin: [null, ''] } } },
              { $group: { _id: { $toUpper: '$couponCode' }, uses: { $sum: 1 }, revenue: { $sum: TOTAL_USD }, discount: { $sum: usdOf({ $ifNull: ['$discount', 0] }) } } },
              { $sort: { uses: -1 } },
              { $limit: 20 },
            ],
            // paid -> shipped; paidAt is new, older orders fall back to createdAt (created after payment)
            shipping: [
              { $match: { shippedAt: { $ne: null } } },
              { $project: { h: { $divide: [{ $subtract: ['$shippedAt', { $ifNull: ['$paidAt', '$createdAt'] }] }, 3600000] } } },
              { $match: { h: { $gte: 0 } } },
              { $group: { _id: null, avg: { $avg: '$h' }, n: { $sum: 1 } } },
            ],
          },
        },
      ]),
      customerSplit(from, to),
    ]);

    // continuous series, empty buckets = 0
    const hit = new Map((f?.series || []).map((s) => [new Date(s._id).toISOString().slice(0, 10), s]));
    const revenueSeries = [];
    for (let b = bucketStart(from, unit); b < to && revenueSeries.length < 1200; b = nextBucket(b, unit)) {
      const key = b.toISOString().slice(0, 10);
      const s = hit.get(key);
      revenueSeries.push({ date: key, revenueUSD: round2(s?.revenue), orders: s?.orders || 0 });
    }

    const ship = f?.shipping?.[0];
    res.json({
      range: { from, to, granularity: unit },
      revenueSeries,
      topProducts: (f?.topProducts || []).map((p) => ({
        productId: typeof p._id === 'string' ? null : p._id, name: p.name || String(p._id || ''), image: absoluteImage(p.image), units: p.units, revenueUSD: round2(p.revenue),
      })),
      colors: (f?.colors || []).map((c) => ({ name: c._id, units: c.units })),
      sizes: (f?.sizes || []).map((c) => ({ name: c._id, units: c.units })),
      countries: (f?.countries || []).map((c) => ({ country: c._id, revenueUSD: round2(c.revenue), orders: c.orders })),
      coupons: (f?.coupons || []).map((c) => ({ code: c._id, uses: c.uses, revenueUSD: round2(c.revenue), discountUSD: round2(c.discount) })),
      newVsReturning: {
        new: split.newCustomers,
        returning: split.returningCustomers,
        newRevenueUSD: split.newRevenueUSD,
        returningRevenueUSD: split.returningRevenueUSD,
      },
      avgHoursPaidToShipped: ship ? Math.round(ship.avg * 10) / 10 : null,
      shippedCount: ship?.n || 0,
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

export default router;
