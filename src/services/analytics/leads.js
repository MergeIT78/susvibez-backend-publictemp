// "Aproape au cumpărat": GET /api/analytics/leads and POST /api/analytics/leads/:id/email
// (contract ANALIZA.md section 2). A lead is
//   - a visit that left its email at checkout and did not buy (id "s_<session id>"), or
//   - an Order whose payment failed (id "o_<order id>").
// One lead per customer email (the latest). A lead disappears once that email pays, unless a
// recovery mail went out before: then it stays, marked `recovered`.
// The recovery mail is sent ONLY by a person from the CRM, at most once per email in 7 days.
import mongoose from 'mongoose';
import AnalyticsSession from '../../models/AnalyticsSession.js';
import LeadMail from '../../models/LeadMail.js';
import Order from '../../models/Order.js';
import Product from '../../models/Product.js';
import Settings from '../../models/Settings.js';
import { WITH_EMAIL, round2, normEmail } from '../crm.js';
import { EUR_RATE } from '../pricing.js';
import { deliverEmail } from '../mailer.js';
import { absoluteImage, recipientOf } from '../orderEmail.js';
import { previousRange } from './overview.js';

const DAY = 86400000;
export const RESEND_GUARD_DAYS = 7;
const COUNTED = { $or: [{ status: 'sent' }, { outbox: true }] }; // a mail that really left (or the dev outbox)

const usd = (o) => round2(o.currency === 'EUR' ? (Number(o.total) || 0) / EUR_RATE : Number(o.total) || 0);
const qtyOf = (lines) => (lines || []).reduce((n, l) => n + (Number(l.qty ?? l.quantity) || 1), 0);
const cartValue = (s) => (s.value !== undefined && s.value !== null ? round2(s.value) : round2((s.cart || []).reduce((n, l) => n + (Number(l.price) || 0) * (Number(l.qty) || 1), 0)));
const fullName = (a) => [a?.firstName, a?.lastName].map((x) => String(x || '').trim()).filter(Boolean).join(' ');

/** email -> latest paid order date, for orders created at or after `since`. */
async function paidAfter(emails, since) {
  if (!emails.length) return new Map();
  const rows = await Order.aggregate([
    { $match: { paymentStatus: 'paid', createdAt: { $gte: since } } },
    { $project: { shippingAddress: 1, guestEmail: 1, user: 1, createdAt: 1 } },
    ...WITH_EMAIL,
    { $match: { email: { $in: emails } } },
    { $group: { _id: '$email', last: { $max: '$createdAt' } } },
  ]);
  return new Map(rows.map((r) => [r._id, r.last]));
}

/** email -> latest counted recovery mail date. */
async function mailsFor(emails) {
  if (!emails.length) return new Map();
  const rows = await LeadMail.aggregate([
    { $match: { email: { $in: emails }, ...COUNTED } },
    { $group: { _id: '$email', at: { $max: '$at' } } },
  ]);
  return new Map(rows.map((r) => [r._id, r.at]));
}

async function buildLeads(from, to) {
  const [sessions, failed, withoutEmail] = await Promise.all([
    AnalyticsSession.find({ emailAt: { $gte: from, $lt: to }, email: { $nin: [null, ''] }, 'steps.purchase': { $ne: true } })
      .sort({ emailAt: -1 }).limit(500).select('email emailAt last cart value source').lean(),
    Order.aggregate([
      { $match: { paymentStatus: 'failed', createdAt: { $gte: from, $lt: to } } },
      { $sort: { createdAt: -1 } },
      { $limit: 300 },
      { $project: { shippingAddress: 1, guestEmail: 1, user: 1, createdAt: 1, items: 1, total: 1, currency: 1 } },
      ...WITH_EMAIL,
    ]),
    AnalyticsSession.countDocuments({
      start: { $gte: from, $lt: to }, 'steps.add_to_cart': true, 'steps.purchase': { $ne: true }, email: { $in: [null, ''] },
    }),
  ]);

  const cands = [];
  for (const s of sessions) {
    cands.push({
      id: `s_${s._id}`, name: '', email: s.email, value: cartValue(s), items: qtyOf(s.cart),
      stage: 'checkout_email', source: s.source || null, at: s.emailAt || s.last,
    });
  }
  const failedEmails = [];
  for (const o of failed) {
    if (!o.email) continue;
    failedEmails.push(o.email);
    cands.push({
      id: `o_${o._id}`, name: fullName(o.shippingAddress), email: o.email, value: usd(o), items: qtyOf(o.items),
      stage: 'payment_failed', source: null, at: o.createdAt,
    });
  }
  cands.sort((a, b) => b.at - a.at);
  const seen = new Set();
  const uniq = cands.filter((c) => (seen.has(c.email) ? false : (seen.add(c.email), true)));
  const emails = uniq.map((c) => c.email);
  const minAt = uniq.length ? new Date(Math.min(...uniq.map((c) => +c.at))) : to;

  const [paid, mails, names, srcs] = await Promise.all([
    paidAfter(emails, minAt),
    mailsFor(emails),
    // a name for checkout-only leads: from any earlier order with the same email
    emails.length ? Order.aggregate([
      { $match: { $or: [{ 'shippingAddress.email': { $in: emails } }, { guestEmail: { $in: emails } }] } },
      { $sort: { createdAt: -1 } },
      { $project: { shippingAddress: 1, guestEmail: 1, user: 1 } },
      ...WITH_EMAIL,
      { $group: { _id: '$email', a: { $first: '$shippingAddress' } } },
    ]) : [],
    // a source for failed-payment leads: their latest tracked visit
    failedEmails.length ? AnalyticsSession.aggregate([
      { $match: { email: { $in: failedEmails } } },
      { $sort: { last: -1 } },
      { $group: { _id: '$email', source: { $first: '$source' } } },
    ]) : [],
  ]);
  const nameOf = new Map(names.map((r) => [r._id, fullName(r.a)]));
  const srcOf = new Map(srcs.map((r) => [r._id, r.source]));

  const items = [];
  for (const c of uniq) {
    const mailSentAt = mails.get(c.email) || null;
    const paidAt = paid.get(c.email);
    const recovered = Boolean(mailSentAt && paidAt && paidAt > mailSentAt);
    if (paidAt && paidAt > c.at && !recovered) continue; // bought anyway, nothing to recover
    items.push({
      ...c,
      name: c.name || nameOf.get(c.email) || '',
      source: c.source || srcOf.get(c.email) || null,
      at: new Date(c.at).toISOString(),
      mailSentAt: mailSentAt ? new Date(mailSentAt).toISOString() : null,
      recovered,
    });
  }
  return {
    withEmail: items.length,
    valueLeft: round2(items.filter((i) => !i.recovered).reduce((n, i) => n + i.value, 0)),
    recovered: items.filter((i) => i.recovered).length,
    withoutEmail,
    items,
  };
}

export async function leads(from, to) {
  const p = previousRange(from, to);
  const [cur, prev] = await Promise.all([buildLeads(from, to), buildLeads(p.from, p.to)]);
  const { items, ...prevCounts } = prev;
  return { range: { from, to }, ...cur, items: cur.items.slice(0, 100), prev: prevCounts };
}

// ---------------- recovery email ----------------

const httpError = (status, message) => Object.assign(new Error(message), { status });
const inFlight = new Set(); // emails being sent right now (double click)

async function loadLead(id) {
  const m = /^(s|o)_([a-f0-9]{24})$/.exec(String(id || ''));
  if (!m) throw httpError(404, 'Lead-ul nu există.');
  if (m[1] === 's') {
    const s = await AnalyticsSession.findById(m[2]).lean();
    if (!s || !s.email) throw httpError(404, 'Lead-ul nu există.');
    if (s.steps?.purchase) throw httpError(409, 'Clientul a plătit deja.');
    return { kind: 'session', doc: s, email: normEmail(s.email), at: s.emailAt || s.last, stage: 'checkout_email', firstName: '',
      lines: (s.cart || []).map((l) => ({ id: l.id, slug: l.slug, name: l.name, variant: l.variant })) };
  }
  const o = await Order.findById(m[2]).lean();
  if (!o || o.paymentStatus !== 'failed') throw httpError(404, 'Lead-ul nu există.');
  const email = await recipientOf(o);
  if (!email) throw httpError(409, 'Comanda nu are adresă de email.');
  return { kind: 'order', doc: o, email, at: o.createdAt, stage: 'payment_failed', firstName: o.shippingAddress?.firstName || '',
    lines: (o.items || []).map((l) => ({ id: l.product ? String(l.product) : '', name: l.name, variant: [l.color, l.size].filter(Boolean).join(' / '), image: l.image })) };
}

async function storeBase() {
  const s = await Settings.findOne({ key: 'store' }).select('storeName storeUrl freeShippingThreshold').lean();
  const apiBase = String(process.env.PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
  return {
    store: {
      name: s?.storeName || 'SusVibez',
      supportEmail: String(process.env.SUPPORT_EMAIL || '').trim() || 'support@susvibez.com',
      siteUrl: s?.storeUrl || 'https://susvibez.com',
      logoUrl: String(process.env.EMAIL_LOGO_URL || '').trim() || (apiBase ? `${apiBase}/email/logo-480.png` : ''),
    },
    freeShippingOver: s?.freeShippingThreshold ?? 75,
  };
}

async function emailItems(lines, siteUrl) {
  const base = String(siteUrl || 'https://susvibez.com').replace(/\/+$/, '');
  const ids = lines.map((l) => l.id).filter((x) => mongoose.isValidObjectId(x));
  const slugs = lines.map((l) => l.slug).filter(Boolean);
  const prods = (ids.length || slugs.length)
    ? await Product.find({ $or: [{ _id: { $in: ids } }, { slug: { $in: slugs } }] }).select('name slug images active').lean()
    : [];
  const byId = new Map(prods.map((p) => [String(p._id), p]));
  const bySlug = new Map(prods.map((p) => [p.slug, p]));
  return lines.slice(0, 10).map((l) => {
    const p = byId.get(String(l.id)) || (l.slug && bySlug.get(l.slug));
    const slug = p?.slug || l.slug;
    return {
      name: p?.name || l.name || 'Your pick',
      variant: l.variant || '',
      image: absoluteImage(l.image || p?.images?.[0] || ''),
      url: slug && p?.active !== false ? `${base}/product?slug=${encodeURIComponent(slug)}` : `${base}/shop`,
    };
  });
}

/** Renders and delivers the recovery mail for one lead. Throws { status } with a Romanian message. */
export async function sendRecoveryEmail(id, { by = '' } = {}) {
  const lead = await loadLead(id);
  const { email } = lead;
  if (inFlight.has(email)) throw httpError(409, 'Mailul se trimite deja.');
  inFlight.add(email);
  try {
    const recent = await LeadMail.findOne({ email, at: { $gte: new Date(Date.now() - RESEND_GUARD_DAYS * DAY) }, ...COUNTED }).lean();
    if (recent) throw httpError(409, 'Ai trimis deja un mail în ultimele 7 zile.');
    const paid = await paidAfter([email], new Date(lead.at));
    if (paid.get(email)) throw httpError(409, 'Clientul a plătit deja.');

    const { store, freeShippingOver } = await storeBase();
    const items = await emailItems(lead.lines, store.siteUrl);
    let rendered;
    try {
      const mod = await import('../../emails/index.js');
      rendered = mod.renderRecoveryEmail({ store, firstName: lead.firstName, stage: lead.stage, items, shopUrl: `${String(store.siteUrl).replace(/\/+$/, '')}/shop`, freeShippingOver });
    } catch (err) {
      throw httpError(500, `Șablonul de mail nu s-a putut încărca: ${String(err.message).slice(0, 160)}`);
    }
    const r = await deliverEmail({ to: email, subject: rendered.subject, html: rendered.html, text: rendered.text, type: 'recovery', orderNumber: id });
    const at = new Date();
    const entry = {
      leadId: id, email, at, status: r.status, subject: r.subject, error: r.error || '', by,
      ...(r.file ? { outbox: true } : {}), ...(r.redirected ? { redirected: true } : {}),
    };
    await LeadMail.create(entry);
    const counted = r.status === 'sent' || Boolean(r.file);
    if (counted && lead.kind === 'session') await AnalyticsSession.updateOne({ _id: lead.doc._id }, { $set: { mailSentAt: at } });
    if (lead.kind === 'order') {
      // Same timeline as every other order email in the CRM.
      const log = { at, type: 'recovery', to: email, subject: r.subject, status: r.status, error: r.error || '', by: by || 'admin' };
      if (r.redirected) log.redirected = true;
      await Order.updateOne({ _id: lead.doc._id }, { $push: { emailLog: { $each: [log], $slice: -200 } } }).catch(() => {});
    }
    if (!counted) throw httpError(502, r.status === 'failed' ? `Mailul nu a plecat: ${r.error}` : `Mailul nu a plecat: ${r.error || r.status}`);
    return { ok: true, mailSentAt: at.toISOString(), status: r.status, redirected: Boolean(r.redirected), outbox: Boolean(r.file) };
  } finally {
    inFlight.delete(email);
  }
}
