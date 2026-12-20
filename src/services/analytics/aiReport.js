// Daily AI analysis with Claude (contract ANALIZA.md section 4).
// Env: ANTHROPIC_API_KEY (required, else status "off"), AI_MODEL (default claude-opus-5-5).
// ANTHROPIC_BASE_URL is read by the SDK itself (only used by the local test).
// Step 1 "research": web search + web fetch (server tools), pause_turn resumed (max 5).
// Step 2 "report": structured output (zod schema below) from our data + the research notes.
// Only aggregated numbers are sent: never customer names or emails.
// `cost` is an ESTIMATE from usage x the price table below.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import AiReport from '../../models/AiReport.js';
import Product from '../../models/Product.js';
import Settings from '../../models/Settings.js';
import { overview } from './overview.js';
import { leads } from './leads.js';
import { searchReport } from './gsc.js';
import { runSeoAudit } from './seoAudit.js';

const DAY = 86400000;
const HOUR = 3600000;
export const KEEP_REPORTS = 90;
export const MANUAL_EVERY_MS = HOUR;
const MAX_RESUMES = 5;

// USD per million tokens. Cache writes 1.25x input, cache reads 0.1x input. Web search $10 / 1000.
export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
};
export const WEB_SEARCH_USD = 10 / 1000;

export const aiEnabled = () => Boolean(String(process.env.ANTHROPIC_API_KEY || '').trim());
export const aiModel = () => String(process.env.AI_MODEL || '').trim() || 'claude-opus-5-5';

function priceOf(model) {
  const key = Object.keys(PRICES).find((k) => String(model || '').startsWith(k));
  return key ? { ...PRICES[key], known: true } : { ...PRICES['claude-opus-5-5'], known: false };
}

/** Running usage over several API calls (the model of each call can differ after a fallback). */
function usageMeter() {
  const u = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, web_search_requests: 0, web_fetch_requests: 0, calls: 0, models: [] };
  let cost = 0;
  let unknownPrice = false;
  return {
    add(resp) {
      const x = resp?.usage || {};
      const p = priceOf(resp?.model);
      if (!p.known) unknownPrice = true;
      const inT = x.input_tokens || 0;
      const outT = x.output_tokens || 0;
      const cw = x.cache_creation_input_tokens || 0;
      const cr = x.cache_read_input_tokens || 0;
      const ws = x.server_tool_use?.web_search_requests || 0;
      const wf = x.server_tool_use?.web_fetch_requests || 0;
      u.input_tokens += inT; u.output_tokens += outT; u.cache_creation_input_tokens += cw; u.cache_read_input_tokens += cr;
      u.web_search_requests += ws; u.web_fetch_requests += wf; u.calls += 1;
      if (resp?.model && !u.models.includes(resp.model)) u.models.push(resp.model);
      cost += (p.input * (inT + 1.25 * cw + 0.1 * cr) + p.output * outT) / 1e6 + ws * WEB_SEARCH_USD;
    },
    usage: () => ({ ...u, ...(unknownPrice ? { priceUnknown: true } : {}) }),
    cost: () => Math.round(cost * 10000) / 10000,
  };
}

// ---------------- report schema (contract section 4) ----------------
const Level = z.enum(['mare', 'mediu', 'mic']);
export const ReportSchema = z.object({
  summary: z.string().describe('At most 3 sentences.'),
  today: z.array(z.object({ title: z.string(), detail: z.string(), impact: Level })).describe('Exactly 3 actions for today.'),
  conversion: z.array(z.object({ title: z.string(), impact: z.string().describe('Expected effect, short, e.g. "+0,2 pp" or "+4 comenzi/lună". An estimate.') })).describe('At most 5.'),
  ads: z.object({
    verdict: z.enum(['yes', 'small', 'no']),
    reason: z.string(),
    budgetPerDay: z.string().describe('Estimate in USD, e.g. "$15".'),
    days: z.number().describe('Test length in days.'),
    campaigns: z.array(z.object({
      type: z.enum(['shopping', 'search', 'brand', 'pmax']),
      title: z.string(),
      status: z.enum(['recommended', 'try', 'not_now']),
      why: z.string(),
      items: z.array(z.string()).describe('Products or search terms.'),
    })),
    estimate: z.object({
      budget: z.string().describe('Total test budget, e.g. "$210". Estimate.'),
      cpc: z.string().describe('Estimated cost per click, e.g. "$0,45".'),
      orders: z.string().describe('Estimated orders as a range, e.g. "5 la 9".'),
    }),
  }),
  dev: z.array(z.object({
    title: z.string(), why: z.string(),
    area: z.enum(['site', 'crm', 'server', 'seo', 'ads']),
    effort: z.enum(['S', 'M', 'L']),
    impact: Level,
  })).describe('At most 8 things that are missing, for the developer.'),
  seo: z.object({
    issues: z.array(z.object({ page: z.string(), problem: z.string(), fix: z.string(), priority: Level })),
    geo: z.array(z.object({ problem: z.string(), fix: z.string() })),
  }),
  market: z.object({
    trends: z.array(z.object({ title: z.string(), why: z.string() })),
    competitors: z.array(z.object({ name: z.string(), url: z.string(), whatTheyDo: z.string(), weCould: z.string() })),
    ideas: z.array(z.object({ title: z.string(), why: z.string() })),
  }),
  sources: z.array(z.object({ title: z.string(), url: z.string() })),
});

const LIMITS = { today: 3, conversion: 5, dev: 8, 'seo.issues': 15, 'seo.geo': 10, 'market.trends': 6, 'market.competitors': 6, 'market.ideas': 6, 'ads.campaigns': 4, sources: 30 };

/** No em dash anywhere in the CRM (Sebi's rule); a dash between numbers stays a hyphen. */
export function noDash(v) {
  if (typeof v === 'string') return v.replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, '$1-$2').replace(/\s*\u2014\s*/g, ', ').replace(/\s+\u2013\s+/g, ', ');
  if (Array.isArray(v)) return v.map(noDash);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noDash(x)]));
  return v;
}

function finalize(data) {
  const d = noDash(JSON.parse(JSON.stringify(data)));
  for (const [path, n] of Object.entries(LIMITS)) {
    const [a, b] = path.split('.');
    if (b) { if (Array.isArray(d[a]?.[b])) d[a][b] = d[a][b].slice(0, n); } else if (Array.isArray(d[a])) d[a] = d[a].slice(0, n);
  }
  d.sources = (d.sources || []).filter((s) => /^https?:\/\//i.test(s.url || ''));
  return d;
}

// ---------------- our data (aggregated only) ----------------
const EMAIL_G = /[^\s@<>"',;:()[\]]+@[^\s@<>"',;:()[\]]+\.[A-Za-z]{2,}/g;

export async function collectData(now = new Date()) {
  const to = now;
  const from = new Date(now.getTime() - 30 * DAY);
  const [ov, ld, sr, settings, catalog] = await Promise.all([
    overview(from, to),
    leads(from, to),
    searchReport(from, to),
    Settings.findOne({ key: 'store' }).select('freeShippingThreshold storeUrl').lean(),
    Product.find({ active: true }).select('name slug basePrice salePrice onSale tags category featured isNew soldCount').sort({ soldCount: -1 }).limit(250).lean(),
  ]);

  // Audit: home, shop and 5 products (most viewed, else best sellers).
  const bySlug = new Map(catalog.map((p) => [String(p._id), p.slug]));
  const top = ov.products.map((p) => bySlug.get(p.id)).filter(Boolean);
  const slugs = [...new Set([...top, ...catalog.map((p) => p.slug)])].filter(Boolean).slice(0, 5);
  const audit = await runSeoAudit(['/', '/shop', ...slugs.map((s) => `/product?slug=${encodeURIComponent(s)}`)]);

  const data = {
    period: { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), days: 30, note: 'prev = the 30 days before' },
    store: { market: 'US first, ships worldwide', currency: 'USD', freeShippingOverUSD: settings?.freeShippingThreshold ?? 75, reviews: 'collected from our Etsy shop' },
    trackingSince: ov.since,
    kpis: ov.kpis,
    prev: ov.prev,
    funnel: ov.funnel,
    sources: ov.sources,
    devices: ov.devices,
    countries: ov.countries,
    products: ov.products.slice(0, 25).map(({ id, ...p }) => p),
    landingPages: ov.landingPages.slice(0, 15),
    abandonedCheckouts: { withEmail: ld.withEmail, withoutEmail: ld.withoutEmail, valueLeftUSD: ld.valueLeft, recoveredByEmail: ld.recovered },
    searchConsole: sr.configured
      ? { totals: sr.totals, prev: sr.prev, queries: sr.queries.slice(0, 30), pages: sr.pages.slice(0, 20), opportunities: sr.opportunities, lastSync: sr.lastSync }
      : { configured: false },
    catalog: catalog.map((p) => ({
      name: p.name, priceUSD: p.onSale && p.salePrice ? p.salePrice : p.basePrice, ...(p.onSale && p.salePrice ? { regularUSD: p.basePrice } : {}),
      tags: (p.tags || []).slice(0, 6), ...(p.featured ? { bestSeller: true } : {}), ...(p.isNew ? { new: true } : {}),
    })),
    seoAudit: audit,
  };
  // Belt and braces: nothing that looks like an email address leaves the server.
  return JSON.parse(JSON.stringify(data).replace(EMAIL_G, '[email]'));
}

// ---------------- the two model calls ----------------
const SYSTEM_RESEARCH = [
  'You are a senior e-commerce analyst helping a small direct-to-consumer brand of graphic t-shirts (streetwear, humor, "Wear The Vibe"), selling mostly to the United States in USD.',
  'You get aggregated store data (no customer data). Use web search and web fetch to research what the data cannot tell: current US demand and trends for funny / graphic tees and streetwear, 3 to 5 comparable online stores and what they do well (look at their sites), realistic Google Ads and Google Shopping benchmarks for small apparel stores (CPC, conversion rate), and current SEO and GEO (being found and cited by AI assistants) practice that matters for the audit findings.',
  'Write compact research notes in English, as bullet points, each with the URL it comes from. Never invent numbers; label estimates as estimates. Do not write the final report yet.',
].join('\n');

const SYSTEM_REPORT = [
  'You write the daily analysis for the owner of a small online t-shirt store, read in a Romanian admin panel.',
  'Write every text field in Romanian, with simple everyday words, short sentences, no jargon (explain any unavoidable term in a few words).',
  'Never use the em dash character; use a comma or a colon instead.',
  'Base every claim on the store data or the research notes you are given. Budgets, costs per click and order counts are ESTIMATES and must be written as estimates (e.g. "estimare").',
  'Be concrete: name products, pages and search terms from the data. Prefer the few actions that move orders the most.',
  'Field rules: summary at most 3 sentences; today exactly 3 items; conversion at most 5; dev at most 8 (things that are missing in the site, admin, server, SEO or ads setup); seo.issues come from the technical audit; sources are the URLs from the research notes.',
  'Do not mention suppliers, production methods or fulfilment partners.',
].join('\n');

function clientFor() {
  // Large timeout instead of streaming: the SDK refuses long non-streaming calls without one.
  return new Anthropic({ timeout: 10 * 60 * 1000, maxRetries: 2 });
}

const refusalError = (resp, step) => {
  const why = resp?.stop_details?.explanation ? `: ${String(resp.stop_details.explanation).slice(0, 200)}` : '';
  return new Error(`Modelul a refuzat cererea la pasul ${step}${why}`);
};

function collectSources(content, into) {
  for (const b of content || []) {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) if (r?.url) into.set(r.url, r.title || r.url);
    }
    if (b.type === 'web_fetch_tool_result' && b.content?.url) into.set(b.content.url, b.content?.content?.title || b.content.url);
    if (b.type === 'text' && Array.isArray(b.citations)) {
      for (const c of b.citations) if (c?.url) into.set(c.url, c.title || c.url);
    }
  }
}

/** Small brief for the web research step: the full data goes only to the report step. */
export function researchBrief(data) {
  const prices = (data.catalog || []).map((p) => p.priceUSD).filter((x) => typeof x === 'number');
  const seo = data.seoAudit || {};
  return {
    store: data.store,
    products: (data.catalog || []).length,
    priceRangeUSD: prices.length ? [Math.min(...prices), Math.max(...prices)] : null,
    topProducts: (data.catalog || []).slice(0, 15).map((p) => p.name),
    commonTags: Object.entries((data.catalog || []).flatMap((p) => p.tags || []).reduce((m, t) => ((m[t] = (m[t] || 0) + 1), m), {}))
      .sort((a, b) => b[1] - a[1]).slice(0, 15).map(([t]) => t),
    topSearchQueries: (data.searchConsole?.queries || []).slice(0, 10).map((q) => q.query),
    seoFlags: { googleCanCrawl: seo.robotsTxt?.googleCanCrawl, sitemap: seo.sitemapXml?.present, llmsTxt: seo.llmsTxt?.present },
  };
}

export async function research(client, model, data, meter) {
  const params = {
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium' },
    system: SYSTEM_RESEARCH,
    tools: [
      // Kept small on purpose: every server-side step re-reads the whole context (first live run: 1M input tokens, $4.40).
      { type: 'web_search_20260318', name: 'web_search', max_uses: 4 },
      { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 2, max_content_tokens: 4000 },
    ],
  };
  const messages = [{ role: 'user', content: `Store brief (JSON):\n${JSON.stringify(researchBrief(data))}\n\nResearch now and return at most 25 short bullet notes.` }];
  const sources = new Map();
  const notes = [];
  let resp;
  for (let resumes = 0; ; resumes++) {
    resp = await client.beta.messages.create({ ...params, messages });
    meter.add(resp);
    collectSources(resp.content, sources);
    for (const b of resp.content || []) if (b.type === 'text' && b.text) notes.push(b.text);
    if (resp.stop_reason !== 'pause_turn') break;
    if (resumes >= MAX_RESUMES) throw new Error(`Cercetarea a rămas în pauză după ${MAX_RESUMES} reluări.`);
    // server tool loop paused: send the assistant turn back unchanged, the server resumes it
    messages.push({ role: 'assistant', content: resp.content });
  }
  if (resp.stop_reason === 'refusal') throw refusalError(resp, '1 (cercetare)');
  return { notes: notes.join('\n').trim(), sources: [...sources].slice(0, 40).map(([url, title]) => ({ url, title })) };
}

export async function writeReport(client, model, data, notes, meter) {
  const resp = await client.messages.parse({
    model,
    max_tokens: 16000,
    output_config: { effort: 'medium', format: zodOutputFormat(ReportSchema) },
    system: SYSTEM_REPORT,
    messages: [{
      role: 'user',
      content: [
        `STORE DATA (JSON, aggregated, last 30 days, prev = the 30 days before; rates are fractions, 0.012 = 1.2%; seoAudit.robotsTxt already contains the verified verdict per crawler, trust it):\n${JSON.stringify({ ...data, catalog: (data.catalog || []).slice(0, 60), catalogSize: (data.catalog || []).length })}`,
        `RESEARCH NOTES:\n${notes.notes || '(none)'}`,
        `SOURCES FOUND:\n${notes.sources.map((s) => `- ${s.title}: ${s.url}`).join('\n') || '(none)'}`,
        'Write the report now, following the schema.',
      ].join('\n\n'),
    }],
  });
  meter.add(resp);
  if (resp.stop_reason === 'refusal') throw refusalError(resp, '2 (raport)');
  if (resp.stop_reason === 'max_tokens') throw new Error('Raportul a fost tăiat (max_tokens).');
  if (!resp.parsed_output) throw new Error('Raportul nu respectă schema.');
  return resp.parsed_output;
}

// ---------------- job ----------------
let current = null;
export const isRunning = () => Boolean(current);

async function prune() {
  const old = await AiReport.find().sort({ date: -1 }).skip(KEEP_REPORTS).select('_id').lean();
  if (old.length) await AiReport.deleteMany({ _id: { $in: old.map((o) => o._id) } });
}

/** Marks runs that were cut by a restart as errors (boot). */
export async function markStaleRuns() {
  await AiReport.updateMany(
    { status: 'running', date: { $lt: new Date(Date.now() - 30 * 60000) } },
    { $set: { status: 'error', error: 'Rularea a fost întreruptă (serverul a repornit).', finishedAt: new Date() } },
  );
}

/** Starts a run in the background. Returns the report document (status running). */
export async function startAiReport({ trigger = 'manual', by = 'system' } = {}) {
  if (!aiEnabled()) throw Object.assign(new Error('Analiza AI e oprită: lipsește cheia.'), { status: 409, code: 'off' });
  if (current) throw Object.assign(new Error('Rularea e deja în curs.'), { status: 429 });
  const last = await AiReport.findOne().sort({ date: -1 }).lean();
  if (last?.status === 'running' && Date.now() - new Date(last.date) < 30 * 60000) throw Object.assign(new Error('Rularea e deja în curs.'), { status: 429 });
  if (trigger === 'manual' && last && Date.now() - new Date(last.date) < MANUAL_EVERY_MS) {
    const wait = Math.ceil((MANUAL_EVERY_MS - (Date.now() - new Date(last.date))) / 60000);
    throw Object.assign(new Error(`Poți rula manual o dată pe oră. Mai așteaptă ${wait} min.`), { status: 429, retryAfter: wait * 60 });
  }
  if (trigger !== 'manual' && last && Date.now() - new Date(last.date) < 20 * HOUR) return null; // already ran today

  const model = aiModel();
  const doc = await AiReport.create({ status: 'running', trigger, by, model, date: new Date() });
  const meter = usageMeter();
  current = (async () => {
    try {
      const client = clientFor();
      const data = await collectData();
      const notes = await research(client, model, data, meter);
      const report = await writeReport(client, model, data, notes, meter);
      const out = finalize(report);
      if (!out.sources.length) out.sources = notes.sources.slice(0, 30).map((s) => ({ title: noDash(s.title), url: s.url }));
      await AiReport.updateOne({ _id: doc._id }, { $set: { status: 'ok', data: out, usage: meter.usage(), cost: meter.cost(), finishedAt: new Date(), error: null } });
    } catch (err) {
      const msg = err instanceof Anthropic.APIError ? `Eroare API ${err.status ?? ''}: ${String(err.message).slice(0, 240)}` : String(err.message || err).slice(0, 300);
      console.error('AI report failed:', msg);
      await AiReport.updateOne({ _id: doc._id }, { $set: { status: 'error', error: msg, usage: meter.usage(), cost: meter.cost(), finishedAt: new Date() } });
    } finally {
      current = null;
      await prune().catch(() => {});
    }
  })();
  return doc;
}

/** Waits for the run in progress (tests). */
export const waitForAiRun = () => current || Promise.resolve();

/** GET /api/analytics/ai */
export async function latestReport() {
  const off = { status: 'off', date: null, model: null, cost: null, data: null, error: null };
  if (!aiEnabled()) return off;
  const r = await AiReport.findOne().sort({ date: -1 }).lean();
  if (!r) return { status: 'ok', date: null, model: aiModel(), cost: null, data: null, error: null };
  const lastOk = r.status === 'ok' ? null : await AiReport.findOne({ status: 'ok' }).sort({ date: -1 }).select('date cost').lean();
  return {
    status: r.status,
    date: r.date ? new Date(r.date).toISOString() : null,
    model: r.model || null,
    cost: r.cost ?? null,
    data: r.data ?? null,
    error: r.error ?? null,
    trigger: r.trigger,
    nextManualAt: new Date(new Date(r.date).getTime() + MANUAL_EVERY_MS).toISOString(),
    ...(lastOk ? { lastOk: { date: new Date(lastOk.date).toISOString(), cost: lastOk.cost ?? null } } : {}),
  };
}
