// Google Search Console, READ-ONLY (contract ANALIZA.md section 3).
// Env: GSC_SITE_URL (e.g. sc-domain:susvibez.com) and ONE of:
//   GSC_OAUTH_JSON  {client_id, client_secret, refresh_token} of the owner's Google account (raw or base64), preferred;
//   GSC_SERVICE_ACCOUNT_JSON  service account key (raw or base64), the account must be a user of the property.
// GSC_API_URL only overrides the API base (tests). Missing env = feature off, no requests at all.
// Sync: last 5 days; the very first time, the whole history (16 months) in monthly windows.
import { JWT, UserRefreshClient } from 'google-auth-library';
import GscRow from '../../models/GscRow.js';
import AnalyticsMeta from '../../models/AnalyticsMeta.js';
import { previousRange } from './overview.js';

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const DAY = 86400000;
const ROW_LIMIT = 25000;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

/** Service account from GSC_SERVICE_ACCOUNT_JSON (raw JSON or base64). Null if missing/invalid. */
export function parseServiceAccount(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let text = s;
  if (!s.startsWith('{')) {
    try { text = Buffer.from(s, 'base64').toString('utf8'); } catch { return null; }
  }
  try {
    const j = JSON.parse(text);
    if (!j.client_email || !j.private_key) return null;
    return { email: j.client_email, key: String(j.private_key).replace(/\\n/g, '\n') };
  } catch {
    return null;
  }
}

/** Owner OAuth credentials from GSC_OAUTH_JSON (raw JSON or base64). Null if missing/invalid. */
export function parseOAuth(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let text = s;
  if (!s.startsWith('{')) {
    try { text = Buffer.from(s, 'base64').toString('utf8'); } catch { return null; }
  }
  try {
    const j = JSON.parse(text);
    if (!j.client_id || !j.client_secret || !j.refresh_token) return null;
    return { clientId: String(j.client_id), clientSecret: String(j.client_secret), refreshToken: String(j.refresh_token) };
  } catch {
    return null;
  }
}

let warned = false;
export function gscConfig() {
  const site = String(process.env.GSC_SITE_URL || '').trim();
  const rawOAuth = process.env.GSC_OAUTH_JSON;
  const raw = process.env.GSC_SERVICE_ACCOUNT_JSON;
  if (!site || (!raw && !rawOAuth)) return null;
  const oauth = parseOAuth(rawOAuth);
  const sa = oauth ? null : parseServiceAccount(raw);
  if (!oauth && !sa) {
    if (!warned) { console.warn('GSC: GSC_OAUTH_JSON / GSC_SERVICE_ACCOUNT_JSON is not valid (JSON or base64). Search Console sync is off.'); warned = true; }
    return null;
  }
  return { site, sa, oauth, api: String(process.env.GSC_API_URL || 'https://searchconsole.googleapis.com/webmasters/v3').replace(/\/+$/, '') };
}

/** Token provider with the owner's refresh token (read-only scope was granted at login). */
export function oauthTokenProvider(o) {
  const client = new UserRefreshClient(o.clientId, o.clientSecret, o.refreshToken);
  return async () => {
    const t = await client.getAccessToken();
    if (!t?.token) throw new Error('no access token from Google');
    return t.token;
  };
}

/** Default token provider: service account JWT, read-only scope. */
export function jwtTokenProvider(sa) {
  const client = new JWT({ email: sa.email, key: sa.key, scopes: [SCOPE] });
  return async () => {
    const t = await client.getAccessToken();
    if (!t?.token) throw new Error('no access token from Google');
    return t.token;
  };
}

async function query(cfg, token, body) {
  const out = [];
  for (let page = 0; page < 20; page++) {
    const res = await fetch(`${cfg.api}/sites/${encodeURIComponent(cfg.site)}/searchAnalytics/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, rowLimit: ROW_LIMIT, startRow: page * ROW_LIMIT, dataState: 'all' }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(`Search Console ${res.status}: ${String(j?.error?.message || 'request failed').slice(0, 200)}`);
    }
    const j = await res.json();
    const rows = Array.isArray(j.rows) ? j.rows : [];
    out.push(...rows);
    if (rows.length < ROW_LIMIT) break;
  }
  return out;
}

const pathOf = (u) => {
  try { const x = new URL(u); return (x.pathname || '/') + x.search; } catch { return String(u || ''); }
};

async function upsert(docs) {
  for (let i = 0; i < docs.length; i += 1000) {
    const ops = docs.slice(i, i + 1000).map((d) => ({
      updateOne: { filter: { date: d.date, kind: d.kind, key: d.key }, update: { $set: d }, upsert: true },
    }));
    if (ops.length) await GscRow.bulkWrite(ops, { ordered: false });
  }
}

async function syncWindow(cfg, token, start, end) {
  const range = { startDate: start, endDate: end };
  const [totals, queries, pages, qp] = await Promise.all([
    query(cfg, token, { ...range, dimensions: ['date'] }),
    query(cfg, token, { ...range, dimensions: ['date', 'query'] }),
    query(cfg, token, { ...range, dimensions: ['date', 'page'] }),
    query(cfg, token, { ...range, dimensions: ['date', 'query', 'page'] }),
  ]);
  // top page per (date, query), by impressions
  const top = new Map();
  for (const r of qp) {
    const k = `${r.keys[0]}\u0000${r.keys[1]}`;
    const cur = top.get(k);
    if (!cur || r.impressions > cur.impressions) top.set(k, { page: pathOf(r.keys[2]), impressions: r.impressions });
  }
  const row = (kind, date, key, r, extra = {}) => ({
    date, kind, key: String(key).slice(0, 500), clicks: r.clicks || 0, impressions: r.impressions || 0,
    ctr: r4(r.ctr), position: r2(r.position), ...extra,
  });
  const docs = [
    ...totals.map((r) => row('total', r.keys[0], '', r)),
    ...queries.map((r) => row('query', r.keys[0], r.keys[1], r, top.get(`${r.keys[0]}\u0000${r.keys[1]}`) ? { page: top.get(`${r.keys[0]}\u0000${r.keys[1]}`).page } : {})),
    ...pages.map((r) => row('page', r.keys[0], pathOf(r.keys[1]), r)),
  ];
  await upsert(docs);
  return docs.length;
}

let running = null;

/**
 * One sync. `getToken` can be injected (tests); by default a service-account JWT.
 * Returns { ok, rows, from, to } or { ok: false, skipped|error }.
 */
export async function syncGsc({ getToken, now = new Date(), full } = {}) {
  const cfg = gscConfig();
  if (!cfg) return { ok: false, skipped: 'not configured' };
  if (running) return running;
  running = (async () => {
    const meta = await AnalyticsMeta.findOne({ key: 'gsc' }).lean();
    const first = full ?? !(await GscRow.exists({}));
    const end = ymd(now);
    const start = ymd(now.getTime() - (first ? 486 : 4) * DAY); // 16 months the first time, else the last 5 days
    try {
      const token = await (getToken || (cfg.oauth ? oauthTokenProvider(cfg.oauth) : jwtTokenProvider(cfg.sa)))();
      let rows = 0;
      // monthly windows keep each response small on the 512 MB instance
      for (let s = new Date(`${start}T00:00:00Z`); ymd(s) <= end; s = new Date(s.getTime() + 31 * DAY)) {
        const e = new Date(Math.min(s.getTime() + 30 * DAY, new Date(`${end}T00:00:00Z`).getTime()));
        rows += await syncWindow(cfg, token, ymd(s), ymd(e));
      }
      await AnalyticsMeta.updateOne({ key: 'gsc' }, { $set: { value: { ...(meta?.value || {}), lastSync: new Date(), lastError: null, lastRows: rows } } }, { upsert: true });
      return { ok: true, rows, from: start, to: end };
    } catch (err) {
      const msg = String(err.message || err).slice(0, 300);
      await AnalyticsMeta.updateOne({ key: 'gsc' }, { $set: { value: { ...(meta?.value || {}), lastError: msg, lastErrorAt: new Date() } } }, { upsert: true });
      console.error('GSC sync failed:', msg);
      return { ok: false, error: msg };
    } finally {
      running = null;
    }
  })();
  return running;
}

export async function gscLastSync() {
  const m = await AnalyticsMeta.findOne({ key: 'gsc' }).lean();
  return m?.value?.lastSync ? new Date(m.value.lastSync) : null;
}

// ---------------- GET /api/analytics/search ----------------

const weighted = { $sum: { $multiply: ['$position', '$impressions'] } };

async function totalsFor(from, to) {
  const [t] = await GscRow.aggregate([
    { $match: { kind: 'total', date: { $gte: from, $lte: to } } },
    { $group: { _id: null, clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, pw: weighted } },
  ]);
  const clicks = t?.clicks || 0;
  const impressions = t?.impressions || 0;
  return { clicks, impressions, ctr: impressions ? r4(clicks / impressions) : 0, position: impressions ? r2(t.pw / impressions) : 0 };
}

/** from/to are Date (to exclusive), like every analytics route. */
export async function searchReport(fromD, toD) {
  const cfg = gscConfig();
  const lastSync = await gscLastSync();
  const empty = { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  if (!cfg) {
    return { configured: false, site: null, totals: empty, prev: empty, series: [], queries: [], pages: [], opportunities: [], lastSync: lastSync ? lastSync.toISOString() : null };
  }
  const from = ymd(fromD);
  const to = ymd(toD.getTime() - 1);
  const p = previousRange(fromD, toD);
  const group = (kind, extra = {}) => [
    { $match: { kind, date: { $gte: from, $lte: to } } },
    { $sort: { impressions: -1 } },
    { $group: { _id: '$key', clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, pw: weighted, ...extra } },
    { $set: { position: { $cond: [{ $gt: ['$impressions', 0] }, { $divide: ['$pw', '$impressions'] }, 0] } } },
  ];
  const [totals, prev, series, queries, pages, opp] = await Promise.all([
    totalsFor(from, to),
    totalsFor(ymd(p.from), ymd(p.to.getTime() - 1)),
    GscRow.find({ kind: 'total', date: { $gte: from, $lte: to } }).sort({ date: 1 }).select('date clicks impressions -_id').lean(),
    GscRow.aggregate([...group('query'), { $sort: { clicks: -1, impressions: -1 } }, { $limit: 50 }]),
    GscRow.aggregate([...group('page'), { $sort: { clicks: -1, impressions: -1 } }, { $limit: 50 }]),
    GscRow.aggregate([
      ...group('query', { page: { $first: '$page' } }),
      { $match: { position: { $gte: 8, $lte: 20 }, impressions: { $gte: 10 } } },
      { $sort: { impressions: -1 } },
      { $limit: 20 },
    ]),
  ]);
  return {
    configured: true,
    site: cfg.site,
    totals,
    prev,
    series: series.map((s) => ({ date: s.date, clicks: s.clicks, impressions: s.impressions })),
    queries: queries.map((q) => ({ query: q._id, clicks: q.clicks, impressions: q.impressions, ctr: q.impressions ? r4(q.clicks / q.impressions) : 0, position: r2(q.position) })),
    pages: pages.map((q) => ({ page: q._id, clicks: q.clicks, impressions: q.impressions, position: r2(q.position) })),
    opportunities: opp.map((q) => ({ query: q._id, impressions: q.impressions, position: r2(q.position), page: q.page || null })),
    lastSync: lastSync ? lastSync.toISOString() : null,
  };
}
