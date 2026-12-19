// Validation + storage for POST /api/events (contract ANALIZA.md section 1).
// validateBatch throws { status: 400 } on anything outside the contract; storeBatch never throws.
import AnalyticsEvent from '../../models/AnalyticsEvent.js';
import AnalyticsSession from '../../models/AnalyticsSession.js';
import { classifySource, cleanPath, countryOfTz, deviceOf, refHost } from './classify.js';

export const EVENT_TYPES = ['page_view', 'view_item', 'add_to_cart', 'begin_checkout', 'checkout_email', 'purchase', 'search', 'lead'];
const TYPES = new Set(EVENT_TYPES);
const CONSENT = new Set(['all', 'essential', 'na']);
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const UTM_KEYS = ['source', 'medium', 'campaign', 'content', 'term'];
export const MAX_EVENTS = 25;

const bad = (m) => { const e = new Error(m); e.status = 400; throw e; };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined && v !== null;

function str(v, max, name, { required = false } = {}) {
  if (!has(v)) { if (required) bad(`${name} required`); return undefined; }
  if (typeof v !== 'string') bad(`${name} must be a string`);
  if (v.length > max) bad(`${name} too long`);
  return v;
}
function num(v, min, max, name, { int = false } = {}) {
  if (!has(v)) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${name} must be a number`);
  if (v < min || v > max) bad(`${name} out of range`);
  if (int && !Number.isInteger(v)) bad(`${name} must be an integer`);
  return v;
}
function id(v, name) {
  if (!has(v)) return null;
  if (typeof v !== 'string' || !ID_RE.test(v)) bad(`${name} invalid`);
  return v;
}

function line(v, name) {
  if (!isObj(v)) bad(`${name} must be an object`);
  const out = {
    id: str(v.id, 64, `${name}.id`),
    slug: str(v.slug, 200, `${name}.slug`),
    name: str(v.name, 200, `${name}.name`),
    variant: str(v.variant, 200, `${name}.variant`),
    price: num(v.price, 0, 100000, `${name}.price`),
    qty: num(v.qty, 0, 1000, `${name}.qty`, { int: true }),
  };
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === '') delete out[k];
  return out;
}

function event(e, i) {
  const n = `events[${i}]`;
  if (!isObj(e)) bad(`${n} must be an object`);
  const t = str(e.t, 32, `${n}.t`, { required: true });
  if (!TYPES.has(t)) bad(`${n}.t unknown`);
  const ts = num(e.ts, 0, 1e14, `${n}.ts`);
  if (ts === undefined) bad(`${n}.ts required`);
  const path = str(e.path, 512, `${n}.path`, { required: true });
  if (!path.startsWith('/')) bad(`${n}.path must start with /`);
  const out = { t, ts, path, ref: str(e.ref, 1024, `${n}.ref`) || '' };

  if (has(e.utm)) {
    if (!isObj(e.utm)) bad(`${n}.utm must be an object`);
    const utm = {};
    for (const k of UTM_KEYS) {
      const v = str(e.utm[k], 200, `${n}.utm.${k}`);
      if (v) utm[k] = v.trim();
    }
    if (Object.keys(utm).length) out.utm = utm;
  }
  if (has(e.product)) {
    const p = line(e.product, `${n}.product`);
    if (Object.keys(p).length) out.product = p;
  }
  if (has(e.items)) {
    if (!Array.isArray(e.items)) bad(`${n}.items must be an array`);
    if (e.items.length > 50) bad(`${n}.items too many`);
    const items = e.items.map((x, j) => line(x, `${n}.items[${j}]`)).filter((x) => Object.keys(x).length);
    if (items.length) out.items = items;
  }
  const value = num(e.value, 0, 1e6, `${n}.value`);
  if (value !== undefined) out.value = value;
  const orderNumber = str(e.orderNumber, 64, `${n}.orderNumber`);
  if (orderNumber) out.orderNumber = orderNumber.trim();
  const q = str(e.q, 200, `${n}.q`);
  if (q) out.q = q.trim();
  const email = str(e.email, 254, `${n}.email`);
  // The contract allows an email only on checkout_email; anywhere else it is dropped, never stored.
  if (email && t === 'checkout_email') {
    const em = email.trim().toLowerCase();
    if (!EMAIL_RE.test(em)) bad(`${n}.email invalid`);
    out.email = em;
  }
  return out;
}

/** Strict check of the whole body (already JSON-parsed). Returns a normalised copy. */
export function validateBatch(body) {
  if (!isObj(body)) bad('body must be a JSON object');
  if (body.v !== 1) bad('v must be 1');
  const tz = str(body.tz, 64, 'tz');
  if (tz && !TZ_RE.test(tz)) bad('tz invalid');
  const lang = str(body.lang, 35, 'lang');
  const w = num(body.w, 0, 20000, 'w', { int: true });
  let consent = str(body.consent, 16, 'consent');
  if (consent && !CONSENT.has(consent)) bad('consent invalid');
  if (!Array.isArray(body.events)) bad('events must be an array');
  if (body.events.length < 1 || body.events.length > MAX_EVENTS) bad(`events: 1 to ${MAX_EVENTS}`);
  const out = {
    vid: id(body.vid, 'vid'),
    sid: id(body.sid, 'sid'),
    tz: tz || null,
    lang: lang || null,
    w: w ?? null,
    consent: consent || 'na',
    events: body.events.map(event),
  };
  // No consent: only an anonymous visit, no ids, no email (contract section 1).
  if (out.consent === 'essential' || !out.sid) {
    out.vid = null;
    out.sid = null;
    for (const e of out.events) delete e.email;
  }
  return out;
}

const DAY = 86400000;
/** Client clocks are not trusted: anything more than 2 days off becomes the server time. */
function clampTs(ts, now) {
  return ts > now + 5 * 60000 || ts < now - 2 * DAY ? new Date(now) : new Date(ts);
}

function cartLine(x) {
  const o = {};
  for (const k of ['id', 'slug', 'name', 'variant', 'price', 'qty']) if (x[k] !== undefined) o[k] = x[k];
  return o;
}

/**
 * Writes the events and upserts the session. `ctx` = { ua, now }. Never stores the IP.
 * Returns { events, session } counts (for tests/logs).
 */
export async function storeBatch(batch, { ua = '', now = Date.now() } = {}) {
  const device = deviceOf(ua, batch.w);
  const country = countryOfTz(batch.tz);
  const events = batch.events
    .map((e) => ({ ...e, at: clampTs(e.ts, now) }))
    .sort((a, b) => a.at - b.at);

  const docs = events.map((e) => ({
    t: e.t, at: e.at, sid: batch.sid, vid: batch.vid, path: e.path.slice(0, 512), ref: refHost(e.ref) || undefined,
    utm: e.utm, product: e.product, items: e.items, value: e.value, orderNumber: e.orderNumber, q: e.q,
    device, country,
  }));

  let sessions = 0;
  if (!batch.sid) {
    // Anonymous: a page view that comes from outside the site (or with no referrer) starts a visit.
    for (const e of events) {
      if (e.t !== 'page_view') continue;
      const host = refHost(e.ref);
      if (host === 'susvibez.com' || host.endsWith('.susvibez.com')) continue;
      await AnalyticsSession.create({
        sid: null, vid: null, anon: true, start: e.at, last: e.at,
        source: classifySource(e), medium: e.utm?.medium || undefined, campaign: e.utm?.campaign || undefined,
        landing: cleanPath(e.path), device, country,
      });
      sessions++;
    }
  } else {
    const first = events[0];
    const set = {};
    let pushCart = null;
    const begin = [...events].reverse().find((e) => e.t === 'begin_checkout');
    for (const e of events) {
      if (['view_item', 'add_to_cart', 'begin_checkout', 'checkout_email', 'purchase'].includes(e.t)) set[`steps.${e.t}`] = true;
      if (e.t === 'checkout_email' && e.email) { set.email = e.email; set.emailAt = e.at; }
      if (e.t === 'purchase') {
        if (e.orderNumber) set.orderNumber = e.orderNumber;
        if (e.value !== undefined) set.value = e.value;
      }
    }
    if (begin) {
      if (begin.items?.length) set.cart = begin.items.slice(0, 20).map(cartLine);
      if (begin.value !== undefined && !set.orderNumber) set.value = begin.value;
    } else {
      const added = events.filter((e) => e.t === 'add_to_cart' && e.product).map((e) => cartLine(e.product));
      if (added.length) pushCart = added;
    }
    const update = {
      $setOnInsert: {
        sid: batch.sid, vid: batch.vid, anon: false,
        source: classifySource(first), medium: first.utm?.medium || undefined, campaign: first.utm?.campaign || undefined,
        landing: cleanPath(first.path), device, country,
      },
      $min: { start: first.at },
      $max: { last: events[events.length - 1].at },
    };
    if (Object.keys(set).length) update.$set = set;
    if (pushCart) update.$push = { cart: { $each: pushCart, $slice: -20 } };
    const run = () => AnalyticsSession.updateOne({ sid: batch.sid }, update, { upsert: true });
    try {
      await run();
    } catch (err) {
      if (err?.code !== 11000) throw err;
      await run(); // two batches of a new session raced on the insert: the second one now updates
    }
    sessions = 1;
  }
  await AnalyticsEvent.insertMany(docs, { ordered: false });
  return { events: docs.length, sessions };
}
