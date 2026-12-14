// Shared building blocks for the CRM read routes (customers, stats, search).
// All aggregations run inside MongoDB and return small results: the Render instance has 512MB.
import { EUR_RATE } from './pricing.js';

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Normalised customer email (lowercase, trimmed): shipping email, else guest email. */
export const EMAIL_EXPR = {
  $toLower: {
    $trim: {
      input: {
        $cond: [
          { $gt: [{ $strLenCP: { $trim: { input: { $ifNull: ['$shippingAddress.email', ''] } } } }, 0] },
          '$shippingAddress.email',
          { $ifNull: ['$guestEmail', ''] },
        ],
      },
    },
  },
};

/** Stages that add `email` and fall back to the linked account's email when the order has none. */
export const WITH_EMAIL = [
  { $set: { email: EMAIL_EXPR } },
  {
    $lookup: {
      from: 'users', localField: 'user', foreignField: '_id', as: '_u',
      pipeline: [{ $project: { _id: 0, email: 1 } }],
    },
  },
  {
    $set: {
      email: {
        $cond: [
          { $eq: ['$email', ''] },
          { $toLower: { $trim: { input: { $ifNull: [{ $first: '$_u.email' }, ''] } } } },
          '$email',
        ],
      },
    },
  },
  { $unset: '_u' },
];

/** Order total in USD (EUR orders divided by the same EUR_RATE the charge used). */
export const usdOf = (amountExpr) => ({
  $cond: [{ $eq: ['$currency', 'EUR'] }, { $divide: [amountExpr, EUR_RATE] }, amountExpr],
});
export const TOTAL_USD = usdOf({ $ifNull: ['$total', 0] });

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function normEmail(v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

/** Same rule as EMAIL_EXPR, in JS. */
export function orderEmailOf(o) {
  return normEmail(o.shippingAddress?.email) || normEmail(o.guestEmail);
}

const DAY = 86400000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * from/to from the query. 'YYYY-MM-DD' is a UTC day; `to` is inclusive (end of that day).
 * Defaults: last 30 days. Returns { from, to } with `to` exclusive, or throws (status 400).
 */
export function parseRange(query, { defaultDays = 30, maxDays = 1100 } = {}) {
  const bad = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const parse = (v, isTo) => {
    const s = String(v).trim();
    const d = new Date(DATE_ONLY.test(s) ? `${s}T00:00:00.000Z` : s);
    if (Number.isNaN(d.getTime())) bad(`Invalid date: ${s}`);
    return DATE_ONLY.test(s) && isTo ? new Date(d.getTime() + DAY) : d;
  };
  const to = query.to ? parse(query.to, true) : new Date();
  const from = query.from ? parse(query.from, false) : new Date(to.getTime() - defaultDays * DAY);
  if (from >= to) bad('`from` must be before `to`');
  if (to - from > maxDays * DAY) bad(`Range too long (max ${maxDays} days)`);
  return { from, to };
}

export function pageParams(query, { defLimit = 50, maxLimit = 200 } = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defLimit, 1), maxLimit);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
}

export const sortDir = (dir) => (String(dir).toLowerCase() === 'asc' ? 1 : -1);
