// GET /api/analytics/overview (contract ANALIZA.md section 2).
// Visits, funnel, sources, devices, landing pages: from AnalyticsSession (one row per visit, each
// step counted once per visit). Orders and revenue: from Order (paid, USD, by createdAt, UTC),
// exactly like /api/stats. A visit's order = the paid Order whose number its purchase event sent.
// Rates are fractions (0.012 = 1.2%), as in the CRM mock.
import mongoose from 'mongoose';
import AnalyticsSession from '../../models/AnalyticsSession.js';
import AnalyticsEvent from '../../models/AnalyticsEvent.js';
import Order from '../../models/Order.js';
import Product from '../../models/Product.js';
import { TOTAL_USD, round2 } from '../crm.js';

const DAY = 86400000;
export const rate = (part, whole) => (whole ? Math.round((part / whole) * 10000) / 10000 : 0);

/** [prevFrom, from): the period of the same length right before `from`. */
export const previousRange = (from, to) => ({ from: new Date(from.getTime() - (to.getTime() - from.getTime())), to: from });

const PAID_LOOKUP = {
  $lookup: {
    from: 'orders', localField: 'orderNumber', foreignField: 'orderNumber', as: '_o',
    pipeline: [{ $match: { paymentStatus: 'paid' } }, { $project: { _id: 0, usd: TOTAL_USD } }],
  },
};

async function sessionStats(from, to, { full = true } = {}) {
  const facet = {
    kpi: [{
      $group: {
        _id: null,
        visits: { $sum: 1 },
        abandoned: { $sum: { $cond: [{ $and: [{ $eq: ['$steps.add_to_cart', true] }, { $ne: ['$steps.purchase', true] }] }, 1, 0] } },
        view_item: { $sum: { $cond: [{ $eq: ['$steps.view_item', true] }, 1, 0] } },
        add_to_cart: { $sum: { $cond: [{ $eq: ['$steps.add_to_cart', true] }, 1, 0] } },
        begin_checkout: { $sum: { $cond: [{ $eq: ['$steps.begin_checkout', true] }, 1, 0] } },
        purchase: { $sum: { $cond: [{ $eq: ['$steps.purchase', true] }, 1, 0] } },
      },
    }],
  };
  if (full) {
    const by = (field, limit) => [
      { $group: { _id: field, visits: { $sum: 1 }, orders: { $sum: '$_paid' }, revenue: { $sum: '$_rev' } } },
      { $sort: { visits: -1, _id: 1 } },
      ...(limit ? [{ $limit: limit }] : []),
    ];
    facet.sources = by({ $ifNull: ['$source', 'Altele'] });
    facet.devices = by({ $ifNull: ['$device', 'desktop'] });
    facet.countries = by('$country', 30);
    facet.landing = by({ $ifNull: ['$landing', '/'] }, 20);
    facet.series = [{ $group: { _id: { $dateToString: { date: '$start', format: '%Y-%m-%d', timezone: 'UTC' } }, visits: { $sum: 1 } } }];
  }
  const [f] = await AnalyticsSession.aggregate([
    { $match: { start: { $gte: from, $lt: to } } },
    ...(full ? [
      PAID_LOOKUP,
      { $set: { _paid: { $cond: [{ $gt: [{ $size: '$_o' }, 0] }, 1, 0] }, _rev: { $sum: '$_o.usd' } } },
    ] : []),
    { $facet: facet },
  ]);
  return f || {};
}

async function orderStats(from, to, { full = true } = {}) {
  const facet = { kpi: [{ $group: { _id: null, orders: { $sum: 1 }, revenue: { $sum: TOTAL_USD } } }] };
  if (full) {
    facet.series = [{ $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'UTC' } }, orders: { $sum: 1 } } }];
    facet.countries = [{ $group: { _id: { $toUpper: { $ifNull: ['$shippingAddress.country', ''] } }, orders: { $sum: 1 } } }];
    facet.sold = [
      { $unwind: '$items' },
      { $group: { _id: { $ifNull: ['$items.product', '$items.name'] }, name: { $last: '$items.name' }, units: { $sum: { $ifNull: ['$items.quantity', 1] } } } },
    ];
  }
  const [f] = await Order.aggregate([
    { $match: { paymentStatus: 'paid', createdAt: { $gte: from, $lt: to } } },
    { $facet: facet },
  ]);
  return f || {};
}

function kpisOf(s, o) {
  const k = s.kpi?.[0] || {};
  const ok = o.kpi?.[0] || {};
  const visits = k.visits || 0;
  const orders = ok.orders || 0;
  const revenue = round2(ok.revenue);
  return {
    visits,
    conversionRate: rate(orders, visits),
    orders,
    revenue,
    aov: orders ? round2(revenue / orders) : 0,
    abandonedCarts: k.abandoned || 0,
  };
}

/** KPIs only (used for `prev` and by the AI job). */
export async function kpisFor(from, to) {
  const [s, o] = await Promise.all([sessionStats(from, to, { full: false }), orderStats(from, to, { full: false })]);
  return kpisOf(s, o);
}

async function productStats(from, to, soldRows) {
  const rows = await AnalyticsEvent.aggregate([
    { $match: { t: { $in: ['view_item', 'add_to_cart'] }, at: { $gte: from, $lt: to }, 'product.id': { $nin: [null, ''] } } },
    // once per visit and product (anonymous events have no visit: each one counts)
    { $group: { _id: { p: '$product.id', t: '$t', s: { $ifNull: ['$sid', { $toString: '$_id' }] } }, name: { $last: '$product.name' }, slug: { $last: '$product.slug' } } },
    {
      $group: {
        _id: '$_id.p', name: { $last: '$name' }, slug: { $last: '$slug' },
        views: { $sum: { $cond: [{ $eq: ['$_id.t', 'view_item'] }, 1, 0] } },
        addToCart: { $sum: { $cond: [{ $eq: ['$_id.t', 'add_to_cart'] }, 1, 0] } },
      },
    },
    { $sort: { views: -1, addToCart: -1 } },
    { $limit: 60 },
  ]);

  const ids = new Set(rows.map((r) => String(r._id)));
  const sold = new Map(); // product id (string) -> { units, name }
  for (const r of soldRows || []) {
    const k = String(r._id);
    sold.set(k, { units: (sold.get(k)?.units || 0) + r.units, name: r.name });
  }
  // Products that sold in the period but had no tracked views still show up.
  const extra = [...sold.entries()].filter(([k]) => !ids.has(k) && mongoose.isValidObjectId(k)).sort((a, b) => b[1].units - a[1].units).slice(0, 20);

  const objIds = [...ids, ...extra.map(([k]) => k)].filter((k) => mongoose.isValidObjectId(k));
  const slugs = rows.filter((r) => !mongoose.isValidObjectId(String(r._id)) && r.slug).map((r) => r.slug);
  const prods = await Product.find({ $or: [{ _id: { $in: objIds } }, { slug: { $in: slugs } }] }).select('name slug').lean();
  const byId = new Map(prods.map((p) => [String(p._id), p]));
  const bySlug = new Map(prods.map((p) => [p.slug, p]));

  const list = rows.map((r) => {
    const p = byId.get(String(r._id)) || (r.slug && bySlug.get(r.slug));
    const pid = p ? String(p._id) : String(r._id);
    return { id: pid, name: p?.name || r.name || String(r._id), views: r.views, addToCart: r.addToCart, sold: sold.get(pid)?.units || 0 };
  });
  for (const [k, v] of extra) list.push({ id: k, name: byId.get(k)?.name || v.name || k, views: 0, addToCart: 0, sold: v.units });

  const views = list.map((p) => p.views).filter((v) => v >= 20).sort((a, b) => a - b);
  const median = views.length ? views[Math.floor(views.length / 2)] : 20;
  return list.map((p) => ({ ...p, tag: productTag(p, median) }));
}

/**
 * star = adds to cart often, sells, and gets traffic; needs_traffic = converts but few views;
 * leaky = many views, few adds; good = in between; null = not enough data yet.
 */
export function productTag({ views, addToCart, sold }, median = 20) {
  if (views < 20) return addToCart > 0 || sold > 0 ? 'needs_traffic' : null;
  const atc = addToCart / views;
  if (atc >= 0.12 && sold >= 1) return views >= median ? 'star' : 'needs_traffic';
  if (atc < 0.04) return 'leaky';
  return 'good';
}

function dailySeries(from, to, visitRows, orderRows) {
  const v = new Map((visitRows || []).map((r) => [r._id, r.visits]));
  const o = new Map((orderRows || []).map((r) => [r._id, r.orders]));
  const out = [];
  const start = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  for (let d = start; d < to && out.length < 1200; d = new Date(d.getTime() + DAY)) {
    const key = d.toISOString().slice(0, 10);
    out.push({ date: key, visits: v.get(key) || 0, orders: o.get(key) || 0 });
  }
  return out;
}

/** Date of the first stored event (tracking started), ISO or null. */
export async function firstEventDate() {
  const e = await AnalyticsEvent.findOne().sort({ at: 1 }).select('at').lean();
  const s = await AnalyticsSession.findOne().sort({ start: 1 }).select('start').lean();
  const d = [e?.at, s?.start].filter(Boolean).sort((a, b) => a - b)[0];
  return d ? new Date(d).toISOString() : null;
}

export async function overview(from, to) {
  const p = previousRange(from, to);
  const [s, o, prev, since] = await Promise.all([sessionStats(from, to), orderStats(from, to), kpisFor(p.from, p.to), firstEventDate()]);
  const products = await productStats(from, to, o.sold);
  const kpis = kpisOf(s, o);
  const k = s.kpi?.[0] || {};

  const orderCountries = new Map((o.countries || []).filter((c) => c._id).map((c) => [c._id, c.orders]));
  const countries = new Map();
  for (const c of s.countries || []) if (c._id) countries.set(c._id, { country: c._id, visits: c.visits, orders: orderCountries.get(c._id) || 0 });
  for (const [c, n] of orderCountries) if (!countries.has(c)) countries.set(c, { country: c, visits: 0, orders: n });

  return {
    range: { from, to },
    kpis,
    prev,
    prevRange: p,
    funnel: [
      { step: 'visits', count: kpis.visits },
      { step: 'view_item', count: k.view_item || 0 },
      { step: 'add_to_cart', count: k.add_to_cart || 0 },
      { step: 'begin_checkout', count: k.begin_checkout || 0 },
      { step: 'purchase', count: k.purchase || 0 },
    ],
    sources: (s.sources || []).map((r) => ({ source: r._id, visits: r.visits, orders: r.orders, conversionRate: rate(r.orders, r.visits), revenue: round2(r.revenue) })),
    devices: (s.devices || []).map((r) => ({ device: r._id, visits: r.visits, conversionRate: rate(r.orders, r.visits) })),
    countries: [...countries.values()].sort((a, b) => b.visits - a.visits || b.orders - a.orders).slice(0, 20),
    products,
    landingPages: (s.landing || []).map((r) => ({ path: r._id, visits: r.visits, conversionRate: rate(r.orders, r.visits) })),
    series: dailySeries(from, to, s.series, o.series),
    since,
  };
}
