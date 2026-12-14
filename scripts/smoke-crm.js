// CRM smoke test against a RUNNING local server + the LOCAL dev database.
//
//   1. start the server (same .env), for the refund check with a local-only webhook secret:
//        STRIPE_SECRET_KEY=sk_test_local_dummy STRIPE_WEBHOOK_SECRET=whsec_local_smoke PORT=5055 node src/index.js
//   2. node scripts/ensure-local-admin.js
//   3. STRIPE_WEBHOOK_SECRET=whsec_local_smoke node scripts/smoke-crm.js
//
// Creates 2 orders for an INVENTED customer through the public POST /api/orders (pending, no
// payment), walks them through the status flow, checks every new route, then deletes them
// (DELETE /api/orders/:id also reverses stock/soldCount). Refuses to run on a non-local database.
// Prints no credentials and no real customer data (only counts and invented values).
// Also covers the QA defects D1-D5, D7 (CRM-fix, 14.12): a throwaway CUSTOMER account is registered
// in the local DB for the D1 checks and deleted at the end (D6 lives in scripts/test-email-render-prod.js).
import 'dotenv/config';
import crypto from 'crypto';
import { readdir } from 'fs/promises';
import mongoose from 'mongoose';
import { OUTBOX_DIR } from '../src/services/mailer.js';

const BASE = process.env.SMOKE_BASE || `http://127.0.0.1:${process.env.PORT || 5055}/api`;
const uri = process.env.MONGODB_URI || '';
const host = (uri.match(/^mongodb:\/\/(?:[^@/]*@)?([^/:?,]+)/) || [])[1];
if (!['127.0.0.1', 'localhost'].includes(host) || !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(BASE)) {
  console.error('Refusing: smoke test runs only against a local server and a local database.');
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

let TOKEN = '';
async function call(method, path, body, { token = TOKEN, raw, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

const STAMP = Date.now().toString(36);
const EMAIL = `crm-smoke-${STAMP}@example.com`;
const CUST_EMAIL = `crm-smoke-cust-${STAMP}@example.com`;
const REDIRECT = (process.env.EMAIL_REDIRECT_TO || '').trim();
const created = [];
let CUST = null; // { token, id } of the throwaway customer account
let restoreShipped = null;
const outboxCount = async (type, orderNumber) =>
  (await readdir(OUTBOX_DIR).catch(() => [])).filter((f) => f.includes(`-${type}-`) && f.includes(orderNumber)).length;
// Fields a customer must never receive for their own order (D1)
const INTERNAL = ['statusHistory', 'emailLog', 'adminNotes', 'notes', 'stripePaymentIntentId', 'user',
  'confirmationSentAt', 'processingEmailSentAt', 'shippingEmailSentAt', 'deliveredEmailSentAt', 'cancelledEmailSentAt', 'refundedEmailSentAt'];
const leaks = (o) => (o ? INTERNAL.filter((k) => k in o) : ['<missing>']);

async function main() {
  console.log(`CRM smoke on ${BASE}`);

  // ── auth ──
  const h = await call('GET', '/health', undefined, { token: '' });
  ok(h.status === 200, 'GET /health');
  const login = await call('POST', '/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }, { token: '' });
  ok(login.status === 200 && login.json?.user?.role === 'admin', 'admin login');
  TOKEN = login.json?.token || '';
  const noAuth = await call('GET', '/customers', undefined, { token: '' });
  ok(noAuth.status === 401, 'GET /customers without token -> 401');

  // ── old routes still work ──
  const ol = await call('GET', '/orders?limit=5');
  ok(ol.status === 200 && Array.isArray(ol.json?.orders) && typeof ol.json?.total === 'number', 'GET /orders (old shape: orders,total)');
  ok(Array.isArray(ol.json?.items) && ol.json?.page === 1 && typeof ol.json?.pages === 'number', 'GET /orders (new shape: items,page,pages)');
  for (const p of ['/orders/stats/overview', '/orders/stats/dashboard', '/orders/stats/analytics?days=30']) {
    const r = await call('GET', p);
    ok(r.status === 200, `GET ${p} (old)`);
  }

  // ── create 2 invented orders through the public route ──
  const prods = await call('GET', '/products?limit=5', undefined, { token: '' });
  const product = (prods.json?.products || []).find((p) => p.variants?.[0]?.sizes?.[0]);
  ok(Boolean(product), 'found an active product with a variant');
  const v = product.variants[0];
  const addr = {
    firstName: 'Smoke', lastName: `Tester${STAMP}`, email: EMAIL, phone: '000',
    address: '1 Test Street', city: 'Testville', state: 'CA', zip: '90000', country: 'US',
  };
  for (let i = 0; i < 2; i++) {
    const r = await call('POST', '/orders', {
      items: [{ product: product._id, color: v.color, size: v.sizes[0].size, quantity: 1 }],
      shippingAddress: addr, currency: 'USD', country: 'US',
    }, { token: '' });
    ok(r.status === 201 && r.json?.paymentStatus === 'pending', `POST /orders #${i + 1} (pending, untouched route)`);
    if (r.json?._id) created.push(r.json);
  }
  const [o1, o2] = created;

  // ── signed Stripe webhooks (only with the local-only test secret) ──
  const whsec = process.env.STRIPE_WEBHOOK_SECRET;
  const hasWh = Boolean(whsec && whsec.startsWith('whsec_local'));
  const pi = `pi_localsmoke_${STAMP}`;
  const webhook = async (type, object) => {
    const payload = JSON.stringify({ id: `evt_${type}_${STAMP}`, object: 'event', type, data: { object } });
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', whsec).update(`${t}.${payload}`).digest('hex');
    return call('POST', '/webhooks/stripe', undefined, { token: '', raw: payload, headers: { 'Content-Type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` } });
  };
  if (hasWh) {
    // attach an invented PaymentIntent id to test order #2 (local DB), then "pay" it twice (retry)
    await mongoose.connect(uri);
    await mongoose.connection.db.collection('orders').updateOne(
      { _id: new mongoose.Types.ObjectId(o2._id) }, { $set: { stripePaymentIntentId: pi } }
    );
    await mongoose.disconnect();
    const piObj = { id: pi, object: 'payment_intent', amount: 100, currency: 'usd' };
    ok((await webhook('payment_intent.succeeded', piObj)).status === 200, 'signed payment_intent.succeeded accepted');
    await webhook('payment_intent.succeeded', piObj);
    const o = (await call('GET', `/orders/${o2._id}`)).json;
    ok(o?.paymentStatus === 'paid' && o?.fulfillmentStatus === 'processing' && o?.paidAt && o?.processingAt, 'webhook paid -> processing (+paidAt, processingAt)');
    ok((o?.emailLog || []).filter((e) => e.type === 'confirmation').length === 1, 'exactly one confirmation email after a retried webhook');
    ok((o?.statusHistory || []).filter((e) => e.by === 'system').length === 2, 'statusHistory: payment + fulfillment by system');
  } else {
    console.log('  skip webhooks (STRIPE_WEBHOOK_SECRET=whsec_local... not set)');
  }

  // ── sorting ──
  const asc = await call('GET', '/orders?sort=total&dir=asc&limit=50');
  const totals = (asc.json?.items || []).map((o) => o.total ?? 0);
  ok(asc.status === 200 && totals.every((t, i) => i === 0 || totals[i - 1] <= t), 'GET /orders?sort=total&dir=asc is sorted');
  const srch = await call('GET', `/orders?search=${encodeURIComponent(addr.lastName)}`);
  ok(srch.json?.total === 2, 'GET /orders?search= finds the 2 test orders');

  // ── flow processing -> shipped -> delivered ──
  const outboxBefore = new Set(await readdir(OUTBOX_DIR).catch(() => []));
  let r = await call('PUT', `/orders/${o1._id}`, { fulfillmentStatus: 'processing' });
  ok(r.status === 200 && r.json?.fulfillmentStatus === 'processing' && r.json?.processingAt, 'PUT processing (+processingAt)');
  ok(r.json?.statusHistory?.at(-1)?.to === 'processing' && r.json?.statusHistory?.at(-1)?.from === 'unfulfilled', 'statusHistory unfulfilled->processing');
  ok(r.json?.emailLog?.at(-1)?.type === 'processing', 'emailLog processing', JSON.stringify(r.json?.emailLog?.at(-1)));
  {
    const last = r.json?.emailLog?.at(-1);
    ok(REDIRECT
      ? last?.subject?.startsWith(`[TEST → ${EMAIL}] `) && last?.redirected === true
      : !String(last?.subject || '').startsWith('[TEST') && !last?.redirected,
    `D3 emailLog.subject/redirected tell the truth (redirect ${REDIRECT ? 'on' : 'off'})`, String(last?.subject || '').slice(0, 12));
  }

  r = await call('PUT', `/orders/${o1._id}`, { fulfillmentStatus: 'shipped' });
  ok(r.status === 400, 'PUT shipped without AWB -> 400 (fulfill flow kept)');

  r = await call('POST', `/orders/${o1._id}/fulfill`, { trackingNumber: `AWB${STAMP}`, trackingCarrier: 'DHL' });
  ok(r.status === 200 && r.json?.order?.fulfillmentStatus === 'shipped' && r.json?.order?.shippedAt, 'POST /fulfill -> shipped (+shippedAt)');
  ok(['sent', 'skipped'].includes(r.json?.emailStatus), `fulfill email status ${r.json?.emailStatus}`);
  ok(r.json?.order?.emailLog?.at(-1)?.type === 'shipped', 'emailLog shipped');
  ok(r.json?.order?.trackingUrl === `https://www.dhl.com/track?tracking-id=AWB${STAMP}`, 'D4 order has trackingUrl (server carrier table)');

  r = await call('PUT', `/orders/${o1._id}`, { fulfillmentStatus: 'delivered' });
  ok(r.status === 200 && r.json?.deliveredAt, 'PUT delivered (+deliveredAt)');
  ok(r.json?.statusHistory?.length === 3, `statusHistory has 3 entries (${r.json?.statusHistory?.length})`);
  ok(r.json?.emailLog?.length === 3 && r.json?.emailLog?.at(-1)?.type === 'delivered', 'emailLog has processing, shipped, delivered');
  ok(r.json?.emailLog?.every((e) => e.to === EMAIL && e.by && e.at && e.subject), 'emailLog entries carry to/subject/by/at');

  r = await call('PUT', `/orders/${o1._id}`, { fulfillmentStatus: 'delivered' });
  ok(r.json?.emailLog?.length === 3 && r.json?.statusHistory?.length === 3, 'same status again: no new history, no new email');

  const outboxNew = (await readdir(OUTBOX_DIR).catch(() => [])).filter((f) => !outboxBefore.has(f));
  const viaOutbox = !process.env.EMAIL_USER;
  if (viaOutbox) {
    ok(['processing', 'shipped', 'delivered'].every((t) => outboxNew.some((f) => f.includes(`-${t}-`) && f.includes(o1.orderNumber))),
      `tmp/outbox has processing/shipped/delivered files (${outboxNew.length} new)`);
    ok(r.json?.emailLog?.every((e) => e.status === 'skipped'), 'outbox mode -> status skipped');
  }

  // ── settings switch: cancelled email off ──
  const s0 = await call('GET', '/settings');
  ok(['emailOnProcessing', 'emailOnShipped', 'emailOnDelivered', 'emailOnCancelled', 'emailOnRefunded'].every((k) => typeof s0.json?.[k] === 'boolean'), 'GET /settings has emailOn* booleans');
  ok(s0.json?.emailTestMode === Boolean(REDIRECT) && (!REDIRECT || !JSON.stringify(s0.json).includes(REDIRECT)),
    'D4 GET /settings emailTestMode (without the address itself)');
  const prevCancelled = s0.json?.emailOnCancelled;
  await call('PUT', '/settings', { emailOnCancelled: false });
  r = await call('PUT', `/orders/${o2._id}`, { fulfillmentStatus: 'cancelled' });
  ok(r.status === 200 && r.json?.cancelledAt && !(r.json?.emailLog || []).some((e) => e.type === 'cancelled'), 'emailOnCancelled=false -> cancelled without email');
  await call('PUT', '/settings', { emailOnCancelled: prevCancelled !== false });

  // ── preview + manual email ──
  for (const t of ['confirmation', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded']) {
    r = await call('GET', `/orders/${o1._id}/email/preview?type=${t}`);
    ok(r.status === 200 && r.json?.subject && r.json?.html?.includes(o1.orderNumber), `preview ${t}`);
  }
  r = await call('GET', `/orders/${o1._id}/email/preview?type=custom&subject=Hello&bodyText=${encodeURIComponent('<b>x</b> & y')}`);
  ok(r.status === 200 && r.json?.subject === 'Hello' && !r.json?.html?.includes('<b>x</b>'), 'preview custom (body escaped)');
  r = await call('GET', `/orders/${o1._id}/email/preview?type=nope`);
  ok(r.status === 400, 'preview unknown type -> 400');

  r = await call('POST', `/orders/${o1._id}/email`, { type: 'custom', subject: 'A quick note', bodyText: 'Hi, this is a test.' });
  ok(r.status === 200 && r.json?.entry?.type === 'custom' && r.json?.emailLog?.length === 4, 'POST /orders/:id/email custom -> emailLog');
  r = await call('POST', `/orders/${o1._id}/email`, { type: 'custom', subject: 'x' });
  ok(r.status === 400, 'custom without bodyText -> 400');
  r = await call('POST', `/orders/${o1._id}/email`, { type: 'shipped' });
  ok(r.status === 200 && r.json?.entry?.type === 'shipped', 'manual re-send of a status email');

  // ── refund webhook (only when the local test secret is set) ──
  if (hasWh) {
    const send = () => webhook('charge.refunded', { id: `ch_${STAMP}`, object: 'charge', payment_intent: pi });
    r = await send();
    ok(r.status === 200, 'signed charge.refunded webhook accepted');
    await send(); // Stripe retry: must not email twice
    const o = (await call('GET', `/orders/${o2._id}`)).json;
    ok(o?.paymentStatus === 'refunded' && o?.refundedAt, 'webhook -> refunded (+refundedAt)');
    ok(o?.statusHistory?.some((e) => e.field === 'payment' && e.to === 'refunded' && e.by === 'system'), 'statusHistory payment->refunded by system');
    ok((o?.emailLog || []).filter((e) => e.type === 'refunded').length === 1, 'exactly one refunded email after a retried webhook');
    const bad = await call('POST', '/webhooks/stripe', undefined, { token: '', raw: '{}', headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=bad' } });
    ok(bad.status === 400, 'unsigned webhook -> 400');
  }

  // ── D2 + D5: notify:false and the claim after a skipped mail (customer order o3) ──
  const reg = await call('POST', '/auth/register', {
    email: CUST_EMAIL, password: crypto.randomBytes(12).toString('hex'), firstName: 'Smoke', lastName: `Cust${STAMP}`,
  }, { token: '' });
  ok(reg.status === 201 && reg.json?.user?.role === 'customer', 'local customer account registered (for D1)');
  CUST = { token: reg.json?.token || '', id: reg.json?.user?._id || '' };
  const r3 = await call('POST', '/orders', {
    items: [{ product: product._id, color: v.color, size: v.sizes[0].size, quantity: 1 }],
    shippingAddress: { ...addr, lastName: `Cust${STAMP}`, email: CUST_EMAIL }, currency: 'USD', country: 'US',
  }, { token: CUST.token });
  ok(r3.status === 201, 'POST /orders as the customer (o3)');
  if (r3.json?._id) created.push(r3.json);
  const o3 = r3.json;

  r = await call('PUT', `/orders/${o3._id}`, { fulfillmentStatus: 'processing', notify: false });
  ok(r.status === 200 && r.json?.fulfillmentStatus === 'processing' && r.json?.statusHistory?.at(-1)?.to === 'processing',
    'D2 notify:false -> status changed + statusHistory written');
  const procLog = (r.json?.emailLog || []).filter((e) => e.type === 'processing');
  ok(await outboxCount('processing', o3.orderNumber) === 0 && procLog.length === 1 && procLog[0].status === 'skipped' && /notify/.test(procLog[0].error),
    'D2 notify:false -> no mail, one skipped entry with the reason', JSON.stringify(procLog.map((e) => [e.status, e.error])));
  ok(!r.json?.processingEmailSentAt, 'D2 notify:false does not use up the automatic email');

  await call('PUT', `/orders/${o3._id}`, { fulfillmentStatus: 'unfulfilled' });
  r = await call('PUT', `/orders/${o3._id}`, { fulfillmentStatus: 'processing' });
  ok(await outboxCount('processing', o3.orderNumber) + (r.json?.emailLog || []).filter((e) => e.type === 'processing' && e.status === 'sent').length === 1,
    'D2 a later transition without notify:false sends the automatic mail');
  if (!process.env.EMAIL_USER) {
    let a = (await call('GET', `/orders/${o3._id}`)).json;
    ok(a?.processingEmailSentAt === null, 'D5 skipped (no transport) -> claim released, the mail can still go later');
    await call('PUT', `/orders/${o3._id}`, { fulfillmentStatus: 'unfulfilled' });
    await call('PUT', `/orders/${o3._id}`, { fulfillmentStatus: 'processing' });
    a = (await call('GET', `/orders/${o3._id}`)).json;
    ok(await outboxCount('processing', o3.orderNumber) === 1
      && (a?.emailLog || []).filter((e) => e.type === 'processing' && /outbox/.test(e.error)).length === 1,
    'D5 still undeliverable: a repeated transition adds no second outbox file / log entry');
  }

  // ── D7: AWB edit after a first shipment with emailOnShipped=false ──
  const sS = (await call('GET', '/settings')).json;
  restoreShipped = sS?.emailOnShipped !== false;
  await call('PUT', '/settings', { emailOnShipped: false });
  r = await call('POST', `/orders/${o3._id}/fulfill`, { trackingNumber: `AWB1${STAMP}`, trackingCarrier: 'UPS' });
  ok(r.status === 200 && r.json?.emailSkipped === true, 'D7 first fulfill with emailOnShipped=false -> no mail');
  await call('PUT', '/settings', { emailOnShipped: true });
  r = await call('POST', `/orders/${o3._id}/fulfill`, { trackingNumber: `AWB2${STAMP}`, trackingCarrier: 'UPS' });
  ok(r.status === 200 && r.json?.emailSkipped === true && r.json?.order?.trackingNumber === `AWB2${STAMP}`
    && !(r.json?.order?.emailLog || []).some((e) => e.type === 'shipped') && await outboxCount('shipped', o3.orderNumber) === 0,
  'D7 later AWB edit (setting back on) -> still no automatic shipped mail');
  r = await call('POST', `/orders/${o3._id}/fulfill`, { trackingNumber: `AWB2${STAMP}`, trackingCarrier: 'UPS', resendEmail: true });
  ok(r.status === 200 && ['sent', 'skipped'].includes(r.json?.emailStatus) && (r.json?.order?.emailLog || []).filter((e) => e.type === 'shipped').length === 1,
    'D7 resendEmail:true -> the shipped mail goes on request');
  await call('PUT', '/settings', { emailOnShipped: restoreShipped });
  restoreShipped = null;
  await call('PUT', `/orders/${o3._id}`, { adminNotes: `internal ${STAMP}` });

  // ── D1: what the customer receives for their own order ──
  const my = await call('GET', '/orders/my', undefined, { token: CUST.token });
  const mine = (my.json?.orders || []).find((o) => o._id === o3._id);
  ok(my.status === 200 && leaks(mine).length === 0, `D1 GET /orders/my hides internal fields`, String(leaks(mine)));
  ok(mine?.orderNumber === o3.orderNumber && mine?.fulfillmentStatus === 'shipped' && mine?.total === o3.total
    && mine?.items?.length === 1 && mine?.trackingNumber === `AWB2${STAMP}` && mine?.trackingUrl?.startsWith('https://www.ups.com/'),
  'D1 /orders/my keeps the customer fields (+trackingUrl)');
  const one = await call('GET', `/orders/${o3._id}`, undefined, { token: CUST.token });
  ok(one.status === 200 && one.json?.orderNumber === o3.orderNumber && leaks(one.json).length === 0, 'D1 GET /orders/:id (owner) hides internal fields', String(leaks(one.json)));
  const self = await call('GET', `/users/${CUST.id}`, undefined, { token: CUST.token });
  const so = (self.json?.orders || []).find((o) => o._id === o3._id);
  ok(self.status === 200 && leaks(so).length === 0, 'D1 GET /users/:id (self) hides internal order fields', String(leaks(so)));
  const other = await call('GET', `/orders/${o1._id}`, undefined, { token: CUST.token });
  ok(other.status === 403, 'D1 customer cannot read another order');
  const adm = (await call('GET', `/orders/${o3._id}`)).json;
  ok(['statusHistory', 'emailLog', 'adminNotes', 'stripePaymentIntentId'].every((k) => k in (adm || {})) && adm?.adminNotes === `internal ${STAMP}`,
    'D1 admin still gets every field');

  // ── D4: counts on GET /orders ──
  r = await call('GET', '/orders?limit=1');
  const cnt = r.json?.counts;
  const tot = async (q) => (await call('GET', `/orders?limit=1&${q}`)).json?.total;
  ok(cnt && cnt.unfulfilled === await tot('status=unfulfilled&payment=paid') && cnt.processing === await tot('status=processing')
    && cnt.shipped === await tot('status=shipped') && cnt.failed === await tot('payment=failed'),
  'D4 GET /orders counts {unfulfilled(paid), processing, shipped, failed}', JSON.stringify(cnt));

  // ── customers ──
  r = await call('GET', `/customers?search=${encodeURIComponent(EMAIL)}`);
  const c = r.json?.items?.[0];
  ok(r.status === 200 && r.json?.total === 1 && c?.email === EMAIL && c?.allOrdersCount === 2, 'GET /customers?search= aggregates by email');
  ok(['email', 'name', 'country', 'ordersCount', 'totalSpentUSD', 'firstOrderAt', 'lastOrderAt', 'hasAccount'].every((k) => k in c), 'customer item has the forma fields');
  r = await call('GET', `/customers?search=${encodeURIComponent(EMAIL.toUpperCase())}`);
  ok(r.json?.total === 1, 'customer search is case-insensitive');
  r = await call('GET', '/customers?sort=totalSpentUSD&dir=desc&limit=5');
  const spent = (r.json?.items || []).map((x) => x.totalSpentUSD);
  ok(r.status === 200 && spent.every((t, i) => i === 0 || spent[i - 1] >= t) && typeof r.json?.pages === 'number', 'GET /customers sorted by totalSpentUSD desc');
  r = await call('GET', `/customers/${encodeURIComponent(EMAIL.toUpperCase())}`);
  ok(r.status === 200 && r.json?.customer?.email === EMAIL && r.json?.orders?.length === 2, 'GET /customers/:email (normalised) -> profile + 2 orders');
  r = await call('GET', `/customers/${encodeURIComponent(`nobody-${STAMP}@example.com`)}`);
  ok(r.status === 404, 'unknown customer -> 404');

  // ── stats ──
  r = await call('GET', '/stats/overview');
  ok(r.status === 200 && ['revenueUSD', 'orders', 'aovUSD', 'customers', 'newCustomers', 'returningCustomers', 'refundRate', 'cancelRate'].every((k) => typeof r.json?.[k] === 'number'), 'GET /stats/overview (forma keys)');
  {
    const cur = (await call('GET', '/stats/overview?from=2026-11-01&to=2026-11-30')).json;
    const prev = (await call('GET', '/stats/overview?from=2026-10-02&to=2026-10-31')).json;
    const keys = ['revenueUSD', 'orders', 'aovUSD', 'cancelRate', 'refundRate'];
    const frac = (c, p) => (p ? (c - p) / p : null);
    ok(cur?.previous && keys.every((k) => cur.previous[k] === prev?.[k])
      && keys.every((k) => k in (cur.change || {}) && (cur.change[k] === null ? frac(cur[k], prev[k]) === null : Math.abs(cur.change[k] - frac(cur[k], prev[k])) < 1e-9)),
    'D4 /stats/overview previous (same-length period before) + change (fractions)');
  }
  for (const g of ['day', 'week', 'month']) {
    r = await call('GET', `/stats/analytics?from=2026-01-01&to=2026-12-31&granularity=${g}`);
    const keys = ['revenueSeries', 'topProducts', 'colors', 'sizes', 'countries', 'coupons', 'newVsReturning', 'avgHoursPaidToShipped'];
    ok(r.status === 200 && keys.every((k) => k in (r.json || {})) && r.json.revenueSeries.length > 0, `GET /stats/analytics granularity=${g} (${r.json?.revenueSeries?.length} buckets)`);
  }
  ok(r.json?.topProducts?.length > 0 && r.json.topProducts.every((p) => typeof p.image === 'string'), 'D4 topProducts[].image (URL or \'\')');
  r = await call('GET', '/stats/analytics?from=nope');
  ok(r.status === 400, 'bad date -> 400');

  // ── search ──
  r = await call('GET', `/search?q=${encodeURIComponent(addr.lastName)}`);
  ok(r.status === 200 && r.json?.orders?.length === 2 && r.json?.customers?.[0]?.email === EMAIL && Array.isArray(r.json?.products), 'GET /search finds orders + customer');
  r = await call('GET', `/search?q=${encodeURIComponent(product.name.slice(0, 6))}`);
  ok(r.status === 200 && r.json?.products?.length >= 1 && r.json.products.length <= 5, 'GET /search finds products (max 5)');
}

try {
  await main();
} catch (err) {
  fail++;
  console.error('  CRASH', err.message);
} finally {
  for (const o of created) {
    const d = await call('DELETE', `/orders/${o._id}`);
    if (d.status !== 200) console.log(`  cleanup failed for ${o.orderNumber}`);
  }
  if (created.length) console.log(`  cleanup: ${created.length} test orders deleted`);
  if (restoreShipped !== null) await call('PUT', '/settings', { emailOnShipped: restoreShipped });
  if (CUST?.id) {
    const d = await call('DELETE', `/users/${CUST.id}`);
    console.log(d.status === 200 ? '  cleanup: test customer account deleted' : '  cleanup FAILED for the test customer account');
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
