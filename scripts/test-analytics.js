// Local test for the "Analiză" server lane (contract .echipa/contracte/ANALIZA.md, sections 1 to 4).
//
//   node scripts/test-analytics.js
//
// Starts the real app (src/index.js) IN THIS PROCESS against the LOCAL mongod on 127.0.0.1:27018,
// in its own throwaway database (susvibez_analiza_test, dropped at the end), with fake local
// servers for Search Console, Anthropic and the storefront. No real Google, Anthropic or mail call
// is possible: every key is set to empty or to a fake value BEFORE the app (and dotenv) loads.
// All data is invented; nothing about real customers is read or printed.
import http from 'http';
import crypto from 'crypto';
import { existsSync } from 'fs';
import { readdir, readFile, unlink } from 'fs/promises';
import { join } from 'path';

if (existsSync(join(process.cwd(), '.env'))) {
  console.error('Refusing: a .env exists in the current folder (it may hold live keys). Run from the worktree root without .env.');
  process.exit(1);
}

const DB = 'susvibez_analiza_test';
const MONGO = `mongodb://127.0.0.1:27018/${DB}`;
const PORT = 5000 + 700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}/api`;

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); } else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- fake servers
function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      try { await handler(req, res, body); } catch (e) { res.writeHead(500); res.end(String(e.message)); }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

// storefront (SEO audit)
const site = await serve((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('User-agent: *\nAllow: /\nSitemap: https://susvibez.com/sitemap.xml\n'); }
  if (u.pathname === '/sitemap.xml') { res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end('<?xml version="1.0"?><urlset><url><loc>https://susvibez.com/</loc></url><url><loc>https://susvibez.com/shop</loc></url></urlset>'); }
  if (u.pathname === '/llms.txt') { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  const product = u.pathname === '/product';
  res.end(`<!DOCTYPE html><html lang="en"><head><title>${product ? 'Product | SusVibez' : 'SusVibez | Wear The Vibe'}</title>
${product ? '' : '<meta name="description" content="Funny graphic tees.">'}<link rel="canonical" href="https://susvibez.com${u.pathname}">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"SusVibez"}</script></head>
<body><h1>Wear the vibe</h1><img src="a.jpg" alt="Tee"><img src="b.jpg"></body></html>`);
});

// Search Console
const gscCalls = [];
let gscMode = 'ok';
const today = new Date();
const dayStr = (n) => new Date(today.getTime() - n * 86400000).toISOString().slice(0, 10);
const D1 = dayStr(2), D2 = dayStr(3);
const gsc = await serve((req, res, body) => {
  const b = JSON.parse(body || '{}');
  gscCalls.push({ url: req.url, auth: req.headers.authorization, body: b });
  if (gscMode === 'deny') return json(res, 403, { error: { message: 'User does not have sufficient permission' } });
  const inRange = (d) => d >= b.startDate && d <= b.endDate;
  const dates = [D1, D2].filter(inRange);
  const dims = (b.dimensions || []).join(',');
  const rows = [];
  for (const d of dates) {
    if (dims === 'date') rows.push({ keys: [d], clicks: 10, impressions: 500, ctr: 0.02, position: 11 });
    if (dims === 'date,query') {
      rows.push({ keys: [d, 'funny cowboy shirt'], clicks: 3, impressions: 300, ctr: 0.01, position: 12 });
      rows.push({ keys: [d, 'susvibez'], clicks: 7, impressions: 20, ctr: 0.35, position: 1 });
    }
    if (dims === 'date,page') rows.push({ keys: [d, 'https://susvibez.com/product?slug=cowboy-tee'], clicks: 3, impressions: 300, ctr: 0.01, position: 12 });
    if (dims === 'date,query,page') {
      rows.push({ keys: [d, 'funny cowboy shirt', 'https://susvibez.com/product?slug=cowboy-tee'], clicks: 3, impressions: 280, ctr: 0.01, position: 12 });
      rows.push({ keys: [d, 'funny cowboy shirt', 'https://susvibez.com/shop'], clicks: 0, impressions: 20, ctr: 0, position: 30 });
    }
  }
  json(res, 200, { rows, responseAggregationType: 'byProperty' });
});

// Anthropic Messages API
const aiCalls = [];
let aiMode = 'ok';
const PAUSED_CONTENT = [
  { type: 'text', text: 'Looking at current trends.' },
  { type: 'server_tool_use', id: 'srvtoolu_01', name: 'web_search', input: { query: 'funny graphic tee trends 2026' } },
  { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_01', content: [{ type: 'web_search_result', url: 'https://example.com/tee-trends', title: 'Tee trends', encrypted_content: 'x', page_age: null }] },
];
const REPORT = {
  summary: 'Vizitele cresc \u2014 dar comenzile stau pe loc. Pierdem oameni între coș și plată.',
  today: [
    { title: 'Scrie celor care au lăsat coșul', detail: 'Doi oameni au lăsat emailul.', impact: 'mare' },
    { title: 'Arată transportul gratuit', detail: 'Peste $75 e gratuit.', impact: 'mediu' },
    { title: 'Titlu mai bun pe pagina cowboy', detail: 'Poziția 12 în Google.', impact: 'mediu' },
    { title: 'În plus', detail: 'Al patrulea, trebuie tăiat.', impact: 'mic' },
  ],
  conversion: [{ title: 'Apple Pay pe telefon', impact: '+0,3 pp' }],
  ads: {
    verdict: 'small', reason: 'Test mic, estimare.', budgetPerDay: '$15', days: 14,
    campaigns: [{ type: 'shopping', title: 'Google Shopping', status: 'recommended', why: 'Poza apare în Google.', items: ['Cowboy Tee'] }],
    estimate: { budget: '$210', cpc: '$0,45', orders: '5\u20139' },
  },
  dev: [{ title: 'Apple Pay', why: 'Multe vizite de pe telefon.', area: 'site', effort: 'M', impact: 'mare' }],
  seo: { issues: [{ page: '/product', problem: 'Lipsește descrierea meta.', fix: 'Adaugă una.', priority: 'mare' }], geo: [{ problem: 'Nu există llms.txt.', fix: 'Adaugă fișierul.' }] },
  market: {
    trends: [{ title: 'Tricouri western', why: 'Cresc căutările.' }],
    competitors: [{ name: 'Exemplu', url: 'https://example.com', whatTheyDo: 'Colecții tematice.', weCould: 'La fel.' }],
    ideas: [{ title: 'Pachet de 3', why: 'Coș mai mare.' }],
  },
  sources: [{ title: 'Tee trends', url: 'https://example.com/tee-trends' }, { title: 'fără link', url: 'not a url' }],
};
const usage = (i, o, ws = 0) => ({ input_tokens: i, output_tokens: o, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: ws, web_fetch_requests: 0 } });
const msg = (content, stop, u) => ({ id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage: u });
const anthropic = await serve((req, res, body) => {
  const b = JSON.parse(body || '{}');
  aiCalls.push({ url: req.url, headers: req.headers, body: b, raw: body });
  if (!req.url.startsWith('/v1/messages')) return json(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'nope' } });
  if (b.tools) {
    if (aiMode === 'refusal') return json(res, 200, { ...msg([{ type: 'text', text: '' }], 'refusal', usage(500, 10)), stop_details: { type: 'refusal', category: null, explanation: 'test refusal' } });
    const resumed = b.messages.some((m) => m.role === 'assistant');
    if (!resumed) return json(res, 200, msg(PAUSED_CONTENT, 'pause_turn', usage(1000, 200, 1)));
    return json(res, 200, msg([{ type: 'text', text: '- Western tees are trending (estimate).', citations: [{ type: 'web_search_result_location', url: 'https://example.com/tee-trends', title: 'Tee trends', encrypted_index: 'x', cited_text: 'western' }] }], 'end_turn', usage(1500, 300, 1)));
  }
  return json(res, 200, msg([{ type: 'text', text: JSON.stringify(REPORT) }], 'end_turn', usage(3000, 1500)));
});

// ---------------------------------------------------------------- env, then the app
const port = (s) => s.address().port;
Object.assign(process.env, {
  MONGODB_URI: MONGO, PORT: String(PORT), JWT_SECRET: crypto.randomBytes(24).toString('hex'),
  ANALYTICS_TIMERS: 'off', NODE_ENV: 'development',
  ALLOWED_ORIGINS: 'https://admin.susvibez.com',
  AUDIT_SITE_URL: `http://127.0.0.1:${port(site)}`,
  GSC_API_URL: `http://127.0.0.1:${port(gsc)}`,
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port(anthropic)}`,
  // empty = "set" for dotenv, so nothing can be filled in from a stray .env
  EMAIL_USER: '', EMAIL_PASS: '', RESEND_API_KEY: '', EMAIL_REDIRECT_TO: '', ANTHROPIC_API_KEY: '',
  GSC_SERVICE_ACCOUNT_JSON: '', GSC_SITE_URL: '', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', CLOUDINARY_URL: '',
  PUBLIC_API_URL: '', EVENTS_ALLOWED_ORIGINS: '',
});

delete process.env.ANTHROPIC_AUTH_TOKEN;
const { default: mongoose } = await import('mongoose');
const { default: jwt } = await import('jsonwebtoken');
await import('../src/index.js');
const { default: User } = await import('../src/models/User.js');
const { default: Order } = await import('../src/models/Order.js');
const { default: Product } = await import('../src/models/Product.js');
const { default: AnalyticsEvent } = await import('../src/models/AnalyticsEvent.js');
const { default: AnalyticsSession } = await import('../src/models/AnalyticsSession.js');
const { default: GscRow } = await import('../src/models/GscRow.js');
const { default: AiReport } = await import('../src/models/AiReport.js');
const { default: LeadMail } = await import('../src/models/LeadMail.js');
const { OUTBOX_DIR } = await import('../src/services/mailer.js');
const { syncGsc, parseServiceAccount, jwtTokenProvider } = await import('../src/services/analytics/gsc.js');
const { waitForAiRun, noDash } = await import('../src/services/analytics/aiReport.js');
const { classifySource, deviceOf, countryOfTz, cleanPath } = await import('../src/services/analytics/classify.js');

// wait for the server
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not up yet */ }
  await sleep(100);
}
if (mongoose.connection.name !== DB || !['127.0.0.1', 'localhost'].includes(mongoose.connection.host)) {
  console.error('Refusing: not connected to the local test database.');
  process.exit(1);
}
await mongoose.connection.db.dropDatabase(); // start clean (test DB only)
await Promise.all([AnalyticsEvent, AnalyticsSession, GscRow, Order, User, Product].map((m) => m.syncIndexes()));

const outboxBefore = new Set(await readdir(OUTBOX_DIR).catch(() => []));
const admin = await User.create({ email: 'analytics-admin@example.test', password: crypto.randomBytes(12).toString('hex'), role: 'admin' });
const TOKEN = jwt.sign({ id: admin._id }, process.env.JWT_SECRET, { expiresIn: '1h' });

async function api(method, path, { body, token = TOKEN, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let j = null;
  try { j = await res.json(); } catch { /* empty */ }
  return { status: res.status, json: j, headers: res.headers };
}

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  tablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  bot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
};
let ipN = 1;
async function beacon(payload, { ua = UA.iphone, origin = 'https://susvibez.com', ip, raw, contentType = 'text/plain;charset=UTF-8' } = {}) {
  const res = await fetch(`${BASE}/events`, {
    method: 'POST',
    headers: { 'Content-Type': contentType, 'User-Agent': ua, ...(origin ? { Origin: origin } : {}), 'X-Forwarded-For': ip || `10.1.0.${ipN++ % 250}` },
    body: raw ?? JSON.stringify(payload),
  });
  return res;
}
const ev = (t, extra = {}) => ({ t, ts: Date.now(), path: '/', ref: '', ...extra });
const batch = (sid, events, extra = {}) => ({ v: 1, vid: sid ? `v-${sid}` : null, sid, tz: 'America/New_York', lang: 'en-US', w: 390, consent: 'na', events, ...extra });

async function settle() { await sleep(300); }

// ---------------------------------------------------------------- 0. pure helpers
console.log('Classification');
ok(classifySource({ utm: { source: 'ig' } }) === 'Instagram / Facebook', 'utm ig -> Instagram / Facebook');
ok(classifySource({ utm: { source: 'meta', medium: 'paid' } }) === 'Instagram / Facebook', 'utm meta -> Instagram / Facebook');
ok(classifySource({ utm: { source: 'google', medium: 'cpc' } }) === 'Google Ads', 'utm google + cpc -> Google Ads');
ok(classifySource({ ref: 'https://www.google.co.uk/' }) === 'Google (căutare)', 'ref google.co.uk -> Google (căutare)');
ok(classifySource({ ref: 'https://www.bing.com/search?q=x' }) === 'Altele', 'ref bing -> Altele');
ok(classifySource({ ref: 'https://duckduckgo.com/' }) === 'Altele', 'ref duckduckgo -> Altele');
ok(classifySource({ ref: 'https://search.yahoo.com/' }) === 'Altele', 'ref yahoo -> Altele');
ok(classifySource({ ref: 'https://www.tiktok.com/@x' }) === 'TikTok', 'ref tiktok -> TikTok');
ok(classifySource({ utm: { source: 'etsy' } }) === 'Etsy', 'utm etsy -> Etsy');
ok(classifySource({ ref: 'https://www.etsy.com/shop/x' }) === 'Etsy', 'ref etsy -> Etsy');
ok(classifySource({ utm: { source: 'newsletter', medium: 'email' } }) === 'Email', 'utm medium email -> Email');
ok(classifySource({ ref: '' }) === 'Direct', 'no ref, no utm -> Direct');
ok(classifySource({ utm: { source: 'google', medium: 'cpc' }, ref: 'https://www.tiktok.com/' }) === 'Google Ads', 'utm wins over ref');
ok(classifySource({ ref: 'https://some-blog.example/' }) === 'Altele', 'unknown ref -> Altele');
ok(deviceOf(UA.iphone, 390) === 'mobile' && deviceOf(UA.mac, 1440) === 'desktop' && deviceOf(UA.tablet, 1200) === 'tablet', 'device from UA');
ok(countryOfTz('America/Chicago') === 'US' && countryOfTz('Europe/Bucharest') === 'RO' && countryOfTz('Mars/Phobos') === null, 'country from tz, null when unknown');
ok(cleanPath('/product.html?slug=cowboy-tee&utm_source=ig&fbclid=1') === '/product?slug=cowboy-tee', 'landing path cleaned (utm + click ids dropped)');
ok(noDash('a \u2014 b 5\u20139') === 'a, b 5-9', 'em dash removed from AI text');

// ---------------------------------------------------------------- 1. /api/events
console.log('POST /api/events: validation, CORS, limits');
const p1 = await Product.create({ name: 'Cowboy Tee', slug: 'cowboy-tee', basePrice: 30, images: ['https://img.example/cowboy.jpg'], variants: [{ color: 'Black', sizes: [{ size: 'M', stock: 5 }] }] });
const p2 = await Product.create({ name: 'Late Shift Tee', slug: 'late-shift-tee', basePrice: 25, variants: [{ color: 'White', sizes: [{ size: 'L', stock: 5 }] }] });
const P1 = { id: String(p1._id), slug: 'cowboy-tee', name: 'Cowboy Tee', variant: 'Black / M', price: 30, qty: 1 };
const P2 = { id: String(p2._id), slug: 'late-shift-tee', name: 'Late Shift Tee', variant: 'White / L', price: 25, qty: 1 };

let r = await beacon(batch('sessValid01', [ev('page_view')]));
ok(r.status === 204, 'valid text/plain beacon -> 204');
ok(r.headers.get('access-control-allow-origin') === 'https://susvibez.com', 'CORS: susvibez.com allowed even with a strict ALLOWED_ORIGINS');
r = await beacon(batch('sessValid02', [ev('page_view')]), { origin: 'https://www.susvibez.com', contentType: 'application/json' });
ok(r.status === 204 && r.headers.get('access-control-allow-origin') === 'https://www.susvibez.com', 'CORS: www.susvibez.com allowed (application/json too)');
const pre = await fetch(`${BASE}/events`, { method: 'OPTIONS', headers: { Origin: 'https://www.susvibez.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
ok(pre.status === 204 && /POST/.test(pre.headers.get('access-control-allow-methods') || ''), 'CORS preflight answered');
r = await beacon(batch('sessEvil0001', [ev('page_view')]), { origin: 'https://evil.example' });
ok(r.status === 403, 'other origin -> 403');
const bads = [
  ['invalid JSON', { raw: '{not json' }],
  ['v must be 1', { payload: { ...batch('sessBad0001', [ev('page_view')]), v: 2 } }],
  ['unknown event type', { payload: batch('sessBad0002', [ev('click')]) }],
  ['26 events', { payload: batch('sessBad0003', Array.from({ length: 26 }, () => ev('page_view'))) }],
  ['0 events', { payload: batch('sessBad0004', []) }],
  ['path without /', { payload: batch('sessBad0005', [ev('page_view', { path: 'https://x.com/' })]) }],
  ['price as string', { payload: batch('sessBad0006', [ev('view_item', { product: { ...P1, price: '30' } })]) }],
  ['sid with bad chars', { payload: batch('bad sid!', [ev('page_view')]) }],
  ['name too long', { payload: batch('sessBad0007', [ev('view_item', { product: { ...P1, name: 'x'.repeat(201) } })]) }],
  ['bad email at checkout', { payload: batch('sessBad0008', [ev('checkout_email', { email: 'not-an-email' })]) }],
  ['consent outside the list', { payload: batch('sessBad0009', [ev('page_view')], { consent: 'yes' }) }],
  ['events not an array', { payload: { ...batch('sessBad0010', []), events: {} } }],
];
for (const [label, b] of bads) {
  r = await beacon(b.payload, { raw: b.raw });
  ok(r.status === 400, `reject: ${label} -> 400`, `(got ${r.status})`);
}
r = await beacon(null, { raw: JSON.stringify(batch('sessBig00001', [ev('search', { q: 'x' })])).replace('"q":"x"', `"q":"x","pad":"${'y'.repeat(17000)}"`) });
ok(r.status === 413, 'body over 16 KB -> 413', `(got ${r.status})`);
r = await beacon(batch('sessBot00001', [ev('page_view')]), { ua: UA.bot });
ok(r.status === 204, 'bot -> 204 (ignored)');
await settle();
ok((await AnalyticsSession.countDocuments({ sid: { $regex: /^sess(Bad|Bot|Big|Evil)/ } })) === 0, 'nothing stored for rejected, bot or foreign-origin batches');

// rate limit: 120 per minute per IP
let limited = 0, firstLimitedAt = -1;
for (let i = 0; i < 125; i++) {
  r = await beacon(null, { raw: '{}', ip: '10.250.0.9' });
  if (r.status === 429) { limited++; if (firstLimitedAt < 0) firstLimitedAt = i; }
}
ok(firstLimitedAt === 120 && limited === 5, 'rate limit: request 121 from one IP -> 429', `(first at ${firstLimitedAt}, ${limited} limited)`);
r = await beacon(batch('sessOtherIp1', [ev('page_view')]), { ip: '10.250.0.10' });
ok(r.status === 204, 'another IP is not limited');

// ---------------------------------------------------------------- sessions + sources (seed)
console.log('Sessions and sources');
await AnalyticsSession.deleteMany({});
await AnalyticsEvent.deleteMany({});
const S = {
  insta: batch('sessInsta001', [
    ev('page_view', { path: '/?utm_source=instagram&utm_medium=social', utm: { source: 'instagram', medium: 'social', campaign: 'drop1' } }),
    ev('view_item', { path: '/product?slug=cowboy-tee', product: P1 }),
    ev('add_to_cart', { path: '/product?slug=cowboy-tee', product: P1 }),
    ev('begin_checkout', { path: '/checkout', items: [P1], value: 30 }),
    ev('checkout_email', { path: '/checkout', email: 'lead.one@example.com' }),
    ev('purchase', { path: '/order-success', orderNumber: 'SV-TEST1', value: 30, items: [P1] }),
  ]),
  google: batch('sessGoogle01', [
    ev('page_view', { path: '/product?slug=cowboy-tee', ref: 'https://www.google.com/' }),
    ev('view_item', { path: '/product?slug=cowboy-tee', product: P1 }),
    ev('add_to_cart', { product: P2 }),
    ev('begin_checkout', { path: '/checkout', items: [P1, P2], value: 55 }),
    ev('checkout_email', { path: '/checkout', email: 'Lead.Two@Example.com' }),
  ], { tz: 'Europe/London', w: 1440 }),
  ads: batch('sessGAds0001', [ev('page_view', { path: '/shop?gclid=abc', utm: { source: 'google', medium: 'cpc' } })], { tz: 'Mars/Phobos', w: 1200 }),
  tiktok: batch('sessTikTok01', [ev('page_view', { ref: 'https://www.tiktok.com/' }), ev('view_item', { product: P2 }), ev('add_to_cart', { product: P2 })]),
  bing: batch('sessBing0001', [ev('page_view', { ref: 'https://www.bing.com/' })], { w: 1440 }),
  direct: batch('sessDirect01', [ev('page_view')], { w: 1440 }),
  etsy: batch('sessEtsy0001', [ev('page_view', { ref: 'https://www.etsy.com/shop/susvibez' })]),
  email: batch('sessEmail001', [ev('page_view', { utm: { source: 'newsletter', medium: 'email' } }), ev('page_view', { path: '/x', email: 'dropped@example.com' })]),
  ddg: batch('sessDdg00001', [ev('page_view', { ref: 'https://duckduckgo.com/' })]),
  fbclid: batch('sessFbclid01', [ev('page_view', { path: '/?fbclid=xyz' })]),
  four: batch('sessFour0001', [ev('page_view'), ev('add_to_cart', { product: P1 }), ev('begin_checkout', { items: [P1], value: 30 }), ev('checkout_email', { email: 'lead.four@example.com' })]),
};
const uaOf = { google: UA.mac, ads: UA.tablet, bing: UA.mac, direct: UA.mac };
for (const [k, b] of Object.entries(S)) {
  r = await beacon(b, { ua: uaOf[k] || UA.iphone });
  if (r.status !== 204) ok(false, `seed beacon ${k}`, `(got ${r.status})`);
}
// second batch of the same session: source must not change, last moves
await beacon(batch('sessGoogle01', [ev('page_view', { path: '/shop', ref: 'https://susvibez.com/', utm: { source: 'tiktok' } })]), { ua: UA.mac });
// anonymous (consent essential): ids dropped, one visit, internal navigation is not a new visit
await beacon(batch('sessAnon0001', [ev('page_view', { ref: 'https://www.google.com/' }), ev('view_item', { product: P1 })], { consent: 'essential' }));
await beacon(batch(null, [ev('page_view', { path: '/shop', ref: 'https://susvibez.com/' })], { consent: 'essential' }));
await settle();

const sess = Object.fromEntries((await AnalyticsSession.find({ anon: false }).lean()).map((s) => [s.sid, s]));
const expectSrc = { sessInsta001: 'Instagram / Facebook', sessGoogle01: 'Google (căutare)', sessGAds0001: 'Google Ads', sessTikTok01: 'TikTok', sessBing0001: 'Altele', sessDirect01: 'Direct', sessEtsy0001: 'Etsy', sessEmail001: 'Email', sessDdg00001: 'Altele', sessFbclid01: 'Instagram / Facebook', sessFour0001: 'Direct' };
for (const [sid, src] of Object.entries(expectSrc)) ok(sess[sid]?.source === src, `session ${sid}: source ${src}`, `(got ${sess[sid]?.source})`);
ok(sess.sessGoogle01?.device === 'desktop' && sess.sessGoogle01?.country === 'GB', 'device + country fixed at the first event');
ok(sess.sessGAds0001?.device === 'tablet' && sess.sessGAds0001?.country === null, 'tablet; unknown tz -> country null');
ok(sess.sessInsta001?.landing === '/' && sess.sessInsta001?.campaign === 'drop1', 'landing without utm, campaign kept');
ok(sess.sessInsta001?.steps?.purchase && sess.sessInsta001?.orderNumber === 'SV-TEST1', 'purchase step + order number on the session');
ok(sess.sessGoogle01?.email === 'lead.two@example.com' && sess.sessGoogle01?.cart?.length === 2 && sess.sessGoogle01?.value === 55, 'checkout email (lowercased), cart and value on the session');
ok(sess.sessTikTok01?.cart?.length === 1 && !sess.sessTikTok01?.email, 'add_to_cart builds the cart, no email');
ok(!sess.sessEmail001?.email, 'email outside checkout_email is dropped');
const anon = await AnalyticsSession.find({ anon: true }).lean();
ok(anon.length === 1 && anon[0].sid === null && anon[0].vid === null && anon[0].source === 'Google (căutare)', 'no consent: 1 anonymous visit, no ids');
const allDocs = JSON.stringify([await AnalyticsEvent.find().lean(), await AnalyticsSession.find().lean()]);
ok(!/10\.(1|250)\.0\.\d+/.test(allDocs) && !/"ip"/i.test(allDocs), 'no IP address stored anywhere');
ok(!allDocs.includes('dropped@example.com') && !(await AnalyticsEvent.exists({ email: { $exists: true } })), 'emails never stored on events');
ok((await AnalyticsEvent.countDocuments({ sid: 'sessAnon0001' })) === 0 && (await AnalyticsEvent.countDocuments({ sid: null })) === 3, 'anonymous events stored without ids');
const ttl = (await AnalyticsEvent.collection.indexes()).find((i) => i.expireAfterSeconds);
ok(ttl?.expireAfterSeconds === 400 * 86400, 'AnalyticsEvent TTL = 400 days');

// ---------------------------------------------------------------- orders (seed)
const addr = (email, country, firstName = 'Test', lastName = 'Buyer') => ({ firstName, lastName, email, country, address: '1 Test St', city: 'Testville', zip: '00000' });
const item = (p, q = 1) => ({ product: p._id, name: p.name, color: 'Black', size: 'M', price: p.basePrice, quantity: q, image: '' });
const DAY = 86400000;
await Order.create([
  { orderNumber: 'SV-TEST1', items: [item(p1)], total: 30, subtotal: 30, currency: 'USD', paymentStatus: 'paid', fulfillmentStatus: 'processing', shippingAddress: addr('lead.one@example.com', 'US') },
  { orderNumber: 'SV-TEST2', items: [item(p2, 2)], total: 46, subtotal: 46, currency: 'EUR', paymentStatus: 'paid', fulfillmentStatus: 'processing', shippingAddress: addr('someone@example.com', 'DE') },
  { orderNumber: 'SV-TEST4', items: [item(p1)], total: 25, subtotal: 25, currency: 'USD', paymentStatus: 'paid', fulfillmentStatus: 'processing', shippingAddress: addr('lead.four@example.com', 'US') },
  { orderNumber: 'SV-FAIL3', items: [item(p1), item(p2)], total: 41.98, subtotal: 41.98, currency: 'USD', paymentStatus: 'failed', shippingAddress: addr('lead.three@example.com', 'US', 'Taylor', 'Smith') },
  { orderNumber: 'SV-PEND9', items: [item(p1)], total: 30, currency: 'USD', paymentStatus: 'pending', shippingAddress: addr('pending@example.com', 'US') },
]);
const old = await Order.create({ orderNumber: 'SV-TEST0', items: [item(p2)], total: 20, currency: 'USD', paymentStatus: 'paid', shippingAddress: addr('old@example.com', 'US') });
await Order.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 40 * DAY) } });
// lead.four paid AFTER leaving the email: move that session's email time back
await AnalyticsSession.updateOne({ sid: 'sessFour0001' }, { $set: { emailAt: new Date(Date.now() - 3600000) } });

// ---------------------------------------------------------------- 2. overview
console.log('GET /api/analytics/overview');
ok((await api('GET', '/analytics/overview', { token: '' })).status === 401, 'no token -> 401');
const cust = await User.create({ email: 'analytics-cust@example.test', password: 'x'.repeat(12), role: 'customer' });
ok((await api('GET', '/analytics/overview', { token: jwt.sign({ id: cust._id }, process.env.JWT_SECRET) })).status === 403, 'customer token -> 403');
ok((await api('GET', '/analytics/overview?from=bad')).status === 400, 'bad date -> 400');
const ov = (await api('GET', '/analytics/overview')).json || {};
const visits = Object.keys(expectSrc).length + 1; // 11 identified + 1 anonymous
ok(ov.kpis?.visits === visits, `visits = ${visits}`, `(got ${ov.kpis?.visits})`);
ok(ov.kpis?.orders === 3 && ov.kpis?.revenue === 105 && ov.kpis?.aov === 35, 'orders 3, revenue $105 (EUR order in USD), aov $35, from Order', JSON.stringify(ov.kpis));
ok(ov.kpis?.conversionRate === Math.round((3 / visits) * 10000) / 10000, 'conversionRate is a fraction (orders / visits)');
ok(ov.kpis?.abandonedCarts === 3, 'abandonedCarts = visits with add to cart and no purchase (3)', `(got ${ov.kpis?.abandonedCarts})`);
ok(ov.prev?.orders === 1 && ov.prev?.revenue === 20 && ov.prev?.visits === 0, 'prev period: 1 order, $20', JSON.stringify(ov.prev));
const fun = Object.fromEntries((ov.funnel || []).map((f) => [f.step, f.count]));
ok(fun.visits === visits && fun.view_item === 3 && fun.add_to_cart === 4 && fun.begin_checkout === 3 && fun.purchase === 1, 'funnel counts once per visit', JSON.stringify(fun));
ok((ov.funnel || []).map((f) => f.step).join() === 'visits,view_item,add_to_cart,begin_checkout,purchase', 'funnel steps in contract order');
const src = Object.fromEntries((ov.sources || []).map((s) => [s.source, s]));
ok(src['Instagram / Facebook']?.visits === 2 && src['Instagram / Facebook']?.orders === 1 && src['Instagram / Facebook']?.revenue === 30 && src['Instagram / Facebook']?.conversionRate === 0.5, 'source: Instagram / Facebook 2 visits, 1 order, $30', JSON.stringify(src['Instagram / Facebook']));
ok(src['Google (căutare)']?.visits === 2 && src.Altele?.visits === 2 && src.Direct?.visits === 2 && src.TikTok?.visits === 1, 'source visits (anonymous Google visit included)');
const dev = Object.fromEntries((ov.devices || []).map((d) => [d.device, d]));
ok(dev.desktop?.visits === 3 && dev.tablet?.visits === 1 && dev.mobile?.visits === 8 && dev.mobile?.conversionRate === 0.125, 'devices + conversion', JSON.stringify(ov.devices));
const ctry = Object.fromEntries((ov.countries || []).map((c) => [c.country, c]));
ok(ctry.US?.orders === 2 && ctry.DE?.orders === 1 && ctry.GB?.visits === 1 && ctry.US?.visits === 10, 'countries: visits from tz, orders from Order', JSON.stringify(ov.countries));
const prod = (ov.products || []).find((x) => x.id === String(p1._id));
ok(prod?.name === 'Cowboy Tee' && prod?.views === 3 && prod?.addToCart === 2 && prod?.sold === 2 && 'tag' in prod, 'product: views / add to cart / sold (from Order)', JSON.stringify(prod));
ok((ov.products || []).find((x) => x.id === String(p2._id))?.sold === 2, 'sold units counted from paid orders');
ok((ov.landingPages || []).some((l) => l.path === '/shop' && l.visits === 1), 'landing pages cleaned (/shop?gclid -> /shop)');
ok(Array.isArray(ov.series) && ov.series.length >= 30 && ov.series.at(-1).visits === visits && ov.series.at(-1).orders === 3, 'daily series (continuous, UTC)');
ok(typeof ov.since === 'string', 'since = first event date');

// ---------------------------------------------------------------- 3. leads + recovery mail
console.log('Leads and recovery email');
let ld = (await api('GET', '/analytics/leads')).json || {};
const byEmail = Object.fromEntries((ld.items || []).map((i) => [i.email, i]));
ok(ld.withEmail === 2 && byEmail['lead.two@example.com'] && byEmail['lead.three@example.com'], 'withEmail = checkout email lead + failed payment', JSON.stringify(ld.items?.map((i) => i.email)));
ok(!byEmail['lead.one@example.com'] && !byEmail['lead.four@example.com'], 'buyers are not leads (same visit, or paid later)');
const L2 = byEmail['lead.two@example.com'] || {};
const L3 = byEmail['lead.three@example.com'] || {};
ok(L2.stage === 'checkout_email' && L2.value === 55 && L2.items === 2 && L2.source === 'Google (căutare)' && L2.mailSentAt === null, 'session lead shape', JSON.stringify(L2));
ok(L3.stage === 'payment_failed' && L3.name === 'Taylor Smith' && L3.value === 41.98 && L3.items === 2, 'failed payment lead from Order', JSON.stringify(L3));
ok(ld.withoutEmail === 1 && ld.valueLeft === 96.98 && ld.recovered === 0, 'withoutEmail 1, valueLeft $96.98, recovered 0', JSON.stringify({ w: ld.withoutEmail, v: ld.valueLeft, r: ld.recovered }));
ok(ld.prev && typeof ld.prev.withEmail === 'number', 'leads also return the previous period');

r = await api('POST', `/analytics/leads/${L2.id}/email`);
ok(r.status === 200 && r.json?.ok === true && r.json?.outbox === true && typeof r.json?.mailSentAt === 'string', 'recovery mail -> outbox (no transport set)', JSON.stringify(r.json));
const newFiles = (await readdir(OUTBOX_DIR).catch(() => [])).filter((f) => !outboxBefore.has(f) && f.includes('-recovery-'));
const mailHtml = newFiles.length ? await readFile(join(OUTBOX_DIR, newFiles[0]), 'utf8') : '';
ok(newFiles.length === 1 && mailHtml.includes('lead.two@example.com') && mailHtml.includes('You left something in your cart'), 'outbox file: right recipient, English subject');
ok(mailHtml.includes('/product?slug=cowboy-tee') && mailHtml.includes('/product?slug=late-shift-tee') && mailHtml.includes('JOY MEDIA ORIGINAL SRL'), 'links to the products, existing layout/branding');
ok(!mailHtml.includes('\u2014') && !/print-on-demand|printify/i.test(mailHtml), 'no em dash, no supplier words in the mail');
r = await api('POST', `/analytics/leads/${L2.id}/email`);
ok(r.status === 409 && /7 zile/.test(r.json?.message || ''), 'second mail within 7 days -> 409');
await LeadMail.updateMany({ email: 'lead.two@example.com' }, { $set: { at: new Date(Date.now() - 8 * DAY) } });
r = await api('POST', `/analytics/leads/${L2.id}/email`);
ok(r.status === 200, 'after 7 days the guard lets one more through');
r = await api('POST', `/analytics/leads/${L3.id}/email`);
ok(r.status === 200 && r.json?.outbox, 'failed-payment lead mail');
const failOrder = await Order.findOne({ orderNumber: 'SV-FAIL3' }).lean();
ok(failOrder.emailLog?.some((e) => e.type === 'recovery' && e.to === 'lead.three@example.com'), 'order timeline (emailLog) gets the recovery mail');
const mail3 = (await readdir(OUTBOX_DIR)).filter((f) => !outboxBefore.has(f) && f.includes('-recovery-') && f.includes('o_'));
ok(mail3.length === 1 && /did not go through/.test(await readFile(join(OUTBOX_DIR, mail3[0]), 'utf8')), 'failed payment mail text');
ok((await api('POST', '/analytics/leads/s_000000000000000000000000/email')).status === 404 && (await api('POST', '/analytics/leads/nope/email')).status === 404, 'unknown lead -> 404');
// lead.two pays after the mail -> recovered
await Order.create({ orderNumber: 'SV-TEST5', items: [item(p1)], total: 30, currency: 'USD', paymentStatus: 'paid', shippingAddress: addr('lead.two@example.com', 'GB') });
ld = (await api('GET', '/analytics/leads')).json || {};
const L2b = (ld.items || []).find((i) => i.email === 'lead.two@example.com');
ok(ld.recovered === 1 && L2b?.recovered === true && L2b?.mailSentAt && ld.valueLeft === 41.98, 'paid after the mail -> recovered, not in valueLeft', JSON.stringify({ r: ld.recovered, v: ld.valueLeft }));
ok((await LeadMail.countDocuments()) === 3, 'every mail logged (LeadMail)');

// ---------------------------------------------------------------- 4. Search Console
console.log('Search Console');
r = await api('GET', '/analytics/search');
ok(r.status === 200 && r.json?.configured === false && Array.isArray(r.json?.queries) && r.json?.lastSync === null, 'not configured -> configured:false, empty shape');
ok((await syncGsc()).skipped === 'not configured' && gscCalls.length === 0, 'sync is off without env (no request)');
const fakeSa = { type: 'service_account', client_email: 'reader@test-project.iam.gserviceaccount.test', private_key: 'fake-line-1\\nfake-line-2' };
ok(parseServiceAccount(JSON.stringify(fakeSa))?.email === fakeSa.client_email, 'service account: raw JSON');
ok(parseServiceAccount(Buffer.from(JSON.stringify(fakeSa)).toString('base64'))?.key.includes('\n'), 'service account: base64, \\n in key restored');
ok(parseServiceAccount('garbage') === null && parseServiceAccount('{"client_email":"x"}') === null, 'invalid service account -> null');
ok(typeof jwtTokenProvider(parseServiceAccount(JSON.stringify(fakeSa))) === 'function', 'JWT token provider builds without any network call');
process.env.GSC_SITE_URL = 'sc-domain:susvibez.com';
process.env.GSC_SERVICE_ACCOUNT_JSON = Buffer.from(JSON.stringify(fakeSa)).toString('base64');
let g = await syncGsc({ getToken: async () => 'test-token' });
ok(g.ok && g.rows > 0, 'first sync ok', JSON.stringify(g));
ok(gscCalls.length === 64 && gscCalls.every((c) => c.auth === 'Bearer test-token' && c.body.dataState === 'all' && c.url === '/sites/sc-domain%3Asusvibez.com/searchAnalytics/query'), 'first sync: 16 monthly windows x 4 queries, bearer token, encoded site', `(${gscCalls.length} calls)`);
ok(gscCalls.some((c) => c.body.startDate === dayStr(486)), 'first sync goes back 16 months');
ok((await GscRow.countDocuments({ kind: 'total' })) === 2 && (await GscRow.countDocuments({ kind: 'query' })) === 4 && (await GscRow.countDocuments({ kind: 'page' })) === 2, 'rows stored per (date, kind, key)');
gscCalls.length = 0;
g = await syncGsc({ getToken: async () => 'test-token' });
ok(g.ok && gscCalls.length === 4 && gscCalls[0].body.startDate === dayStr(4) && (await GscRow.countDocuments({ kind: 'total' })) === 2, 'next sync: last 5 days only, upsert (no duplicates)');
const sr = (await api('GET', '/analytics/search')).json || {};
ok(sr.configured === true && sr.site === 'sc-domain:susvibez.com' && sr.totals?.clicks === 20 && sr.totals?.impressions === 1000 && sr.totals?.ctr === 0.02 && sr.totals?.position === 11, 'totals', JSON.stringify(sr.totals));
ok(sr.prev?.clicks === 0 && sr.series?.length === 2, 'prev + series');
ok(sr.queries?.[0]?.query === 'susvibez' && sr.queries?.[0]?.clicks === 14, 'queries sorted by clicks');
ok(sr.pages?.[0]?.page === '/product?slug=cowboy-tee', 'pages as site paths');
ok(sr.opportunities?.length === 1 && sr.opportunities[0].query === 'funny cowboy shirt' && sr.opportunities[0].position === 12 && sr.opportunities[0].page === '/product?slug=cowboy-tee', 'opportunity: position 8 to 20, top page', JSON.stringify(sr.opportunities));
ok(typeof sr.lastSync === 'string', 'lastSync set');
gscMode = 'deny';
g = await syncGsc({ getToken: async () => 'test-token' });
ok(g.ok === false && /403/.test(g.error), 'API error is reported, not thrown');
gscMode = 'ok';

// ---------------------------------------------------------------- 5. AI report
console.log('AI report');
r = await api('GET', '/analytics/ai');
ok(r.status === 200 && r.json?.status === 'off' && r.json?.data === null, 'no ANTHROPIC_API_KEY -> status off');
r = await api('POST', '/analytics/ai/run');
ok(r.status === 409 && r.json?.status === 'off' && aiCalls.length === 0, 'run without key -> 409, no request');
process.env.ANTHROPIC_API_KEY = 'test-key-for-the-local-fake-server';
r = await api('POST', '/analytics/ai/run');
ok(r.status === 202 && r.json?.status === 'running', 'manual run -> 202');
ok((await api('GET', '/analytics/ai')).json?.status === 'running', 'status running while it works');
await waitForAiRun();
const ai = (await api('GET', '/analytics/ai')).json || {};
ok(ai.status === 'ok' && ai.model === 'claude-opus-5-5' && ai.error === null, 'report ok', JSON.stringify({ s: ai.status, e: ai.error }));
ok(ai.cost === 0.082, 'cost estimate = usage x price table ($0.082)', `(got ${ai.cost})`);
ok(ai.data?.today?.length === 3 && !JSON.stringify(ai.data).includes('\u2014') && ai.data?.ads?.estimate?.orders === '5-9', 'today cut to 3, em dash removed');
ok(ai.data?.sources?.length === 1 && ai.data.sources[0].url === 'https://example.com/tee-trends', 'sources: only real URLs kept');
const research = aiCalls.filter((c) => c.body.tools);
const parseCall = aiCalls.find((c) => !c.body.tools);
ok(research.length === 2, 'research: paused once, resumed once');
ok(JSON.stringify(research[1]?.body.messages?.[1]) === JSON.stringify({ role: 'assistant', content: PAUSED_CONTENT }) && research[1]?.body.messages.length === 2, 'pause_turn: assistant content sent back unchanged, no extra user message');
const rb = research[0]?.body || {};
ok(rb.tools?.some((t) => t.type === 'web_search_20260318' && t.name === 'web_search' && t.max_uses === 4) && rb.tools?.some((t) => t.type === 'web_fetch_20260318' && t.name === 'web_fetch' && t.max_uses === 2 && t.max_content_tokens === 4000), 'web search (4) + web fetch (2, max 4000 tokens) tools');
ok(rb.output_config?.effort === 'medium' && !('thinking' in rb) && !('budget_tokens' in rb), 'effort medium, no thinking / budget_tokens');
ok(/server-side-fallback-2026-07-01/.test(research[0]?.headers['anthropic-beta'] || '') && rb.fallbacks === 'default', 'refusal fallback: beta header + fallbacks "default"');
ok(parseCall?.body.output_config?.format?.type === 'json_schema' && parseCall?.body.output_config?.effort === 'medium' && !parseCall?.body.tools, 'report step: structured output, no web tools');
ok(aiCalls.every((c) => c.body.messages.at(-1).role === 'user' || research.includes(c)), 'no assistant prefill');
const sent = aiCalls.map((c) => c.raw).join('\n');
ok(!/@example\.com/.test(sent) && !/Taylor|Smith/.test(sent), 'no customer emails or names sent to the model');
const userMsg = String(research[0]?.body.messages?.[0]?.content || '');
const reportCall = aiCalls.find((c) => !research.includes(c));
const reportMsg = JSON.stringify(reportCall?.body.messages || '');
ok(/SusVibez \| Wear The Vibe/.test(reportMsg) && /llmsTxt/.test(reportMsg) && /imagesWithAlt/.test(reportMsg) && /googleCanCrawl/.test(reportMsg), 'server-side SEO audit included in the report step (title, alt coverage, llms.txt, robots verdict)');
ok(userMsg.length < 4000 && /topProducts/.test(userMsg) && !/imagesWithAlt/.test(userMsg), `research step gets a small brief only (${userMsg.length} chars)`);
{
  const { robotsAllows } = await import('../src/services/analytics/seoAudit.js');
  const cf = 'User-agent: *\nContent-Signal: search=yes,ai-train=no\nAllow: /\nUser-agent: GPTBot\nDisallow: /\nUser-agent: Google-Extended\nDisallow: /';
  ok(robotsAllows(cf, 'Googlebot') === true && robotsAllows(cf, 'GPTBot') === false && robotsAllows(cf, 'Google-Extended') === false, 'robots: AI training blocks do not block Google');
  ok(robotsAllows('User-agent: *\nDisallow: /', 'Googlebot') === false && robotsAllows('', 'Googlebot') === true, 'robots: full block and empty file');
}
ok(/funny cowboy shirt/.test(sent), 'Search Console data included');
r = await api('POST', '/analytics/ai/run');
ok(r.status === 429 && r.headers.get('retry-after'), 'second manual run within an hour -> 429');
// refusal + keep 90 reports
await AiReport.updateMany({}, { $set: { date: new Date(Date.now() - 2 * 3600000) } });
await AiReport.insertMany(Array.from({ length: 95 }, (_, i) => ({ status: 'ok', trigger: 'daily', model: 'claude-opus-5-5', date: new Date(Date.now() - (3 + i) * DAY), data: {} })));
aiMode = 'refusal';
r = await api('POST', '/analytics/ai/run');
await waitForAiRun();
const aiErr = (await api('GET', '/analytics/ai')).json || {};
ok(r.status === 202 && aiErr.status === 'error' && /refuzat/.test(aiErr.error || '') && aiErr.lastOk?.date, 'refusal -> report with error (last ok kept)', JSON.stringify({ s: aiErr.status, e: aiErr.error }));
ok((await AiReport.countDocuments()) === 90, 'only 90 reports kept');
process.env.ANTHROPIC_API_KEY = '';
ok((await api('GET', '/analytics/ai')).json?.status === 'off', 'key removed -> off again');

// ---------------------------------------------------------------- cleanup
for (const f of await readdir(OUTBOX_DIR).catch(() => [])) if (!outboxBefore.has(f)) await unlink(join(OUTBOX_DIR, f)).catch(() => {});
await mongoose.connection.db.dropDatabase();
console.log(`\n${pass} passed, ${fail} failed (test database ${DB} dropped)`);
await mongoose.disconnect();
for (const s of [site, gsc, anthropic]) s.close();
process.exit(fail ? 1 : 0);
