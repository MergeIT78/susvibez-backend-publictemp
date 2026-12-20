// Technical SEO / GEO audit done by OUR server (not by the model): plain GET of a few public
// storefront pages and files, with a timeout. AUDIT_SITE_URL overrides the site (tests).
// Reads only public HTML; nothing is sent anywhere.

const UA = 'SusVibezAudit/1.0 (+https://susvibez.com)';
const MAX_BYTES = 1500000;

const siteBase = () => String(process.env.AUDIT_SITE_URL || 'https://susvibez.com').replace(/\/+$/, '');

async function get(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,text/plain,application/xml;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, finalUrl: res.url, text: buf.subarray(0, MAX_BYTES).toString('utf8') };
  } catch (err) {
    return { status: 0, error: String(err.name === 'TimeoutError' ? 'timeout' : err.message).slice(0, 120), text: '' };
  }
}

const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : null;
};
const metaContent = (html, key, val) => {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    if ((attr(m[0], key) || '').toLowerCase() === val) return attr(m[0], 'content');
  }
  return null;
};

function ldTypes(html) {
  const types = new Set();
  let invalid = 0;
  let productHasOffers = null;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const t = n['@type'];
    for (const x of Array.isArray(t) ? t : t ? [t] : []) types.add(String(x));
    if ((Array.isArray(t) ? t : [t]).includes('Product')) productHasOffers = Boolean(n.offers);
    if (n['@graph']) walk(n['@graph']);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1])); } catch { invalid++; }
  }
  return { types: [...types].slice(0, 20), invalid, productHasOffers };
}

/** Facts about one HTML page (as the server receives it, before any JavaScript runs). */
export function auditHtml(html) {
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '') || null;
  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => decode(m[1].replace(/<[^>]+>/g, ' ')));
  let canonical = null;
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if ((attr(m[0], 'rel') || '').toLowerCase() === 'canonical') { canonical = attr(m[0], 'href'); break; }
  }
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const withAlt = imgs.filter((t) => (attr(t, 'alt') || '').trim().length > 0).length;
  const ld = ldTypes(html);
  const desc = metaContent(html, 'name', 'description');
  const robots = metaContent(html, 'name', 'robots');
  return {
    title,
    titleLength: title ? title.length : 0,
    metaDescription: desc,
    metaDescriptionLength: desc ? desc.length : 0,
    h1Count: h1s.length,
    h1: h1s[0] ? h1s[0].slice(0, 120) : null,
    canonical,
    jsonLd: ld.types,
    jsonLdInvalid: ld.invalid,
    productJsonLdHasOffers: ld.productHasOffers,
    images: imgs.length,
    imagesWithAlt: withAlt,
    ogTitle: Boolean(metaContent(html, 'property', 'og:title')),
    ogImage: Boolean(metaContent(html, 'property', 'og:image')),
    noindex: /noindex/i.test(robots || ''),
    lang: (/<html\b[^>]*\blang\s*=\s*["']?([A-Za-z-]+)/i.exec(html) || [])[1] || null,
  };
}

/** paths: e.g. ['/', '/shop', '/product?slug=x', ...] (max 8). */
/**
 * Robots.txt rules per crawler (simple RFC 9309 groups: longest matching user-agent group wins, else "*").
 * Returns whether "/" is allowed for that crawler. Comments and Content-Signal lines are ignored.
 */
export function robotsAllows(text, agent) {
  const groups = []; let cur = null; let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true;
    } else { lastWasAgent = false; if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val }); }
  }
  const a = agent.toLowerCase();
  const pick = groups.filter((g) => g.agents.some((x) => x !== '*' && a.startsWith(x)));
  const use = pick.length ? pick : groups.filter((g) => g.agents.includes('*'));
  const rules = use.flatMap((g) => g.rules).filter((r) => r.path && '/'.startsWith(r.path.replace(/\*$/, '')));
  if (!rules.length) return true;
  const best = rules.sort((x, y) => y.path.length - x.path.length || (y.allow ? 1 : -1))[0];
  return best.allow;
}

const SEARCH_BOTS = ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot'];
const TRAINING_BOTS = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'meta-externalagent'];

export async function runSeoAudit(paths) {
  const base = siteBase();
  const list = [...new Set(paths)].slice(0, 8);
  const pages = [];
  for (const p of list) {
    const r = await get(base + p);
    pages.push({ path: p, status: r.status, ...(r.error ? { error: r.error } : {}), ...(r.status >= 200 && r.status < 400 && r.text ? auditHtml(r.text) : {}) });
  }
  const [robots, sitemap, llms] = await Promise.all([get(`${base}/robots.txt`), get(`${base}/sitemap.xml`), get(`${base}/llms.txt`)]);
  const okText = (r) => r.status >= 200 && r.status < 300 && !/<html/i.test(r.text.slice(0, 500));
  return {
    site: base,
    checkedAt: new Date().toISOString(),
    pages,
    robotsTxt: {
      status: robots.status,
      present: okText(robots),
      hasSitemapLine: okText(robots) && /^\s*sitemap\s*:/im.test(robots.text),
      // Verdict per crawler, computed here so the model never has to read the raw file.
      ...(okText(robots) ? {
        googleCanCrawl: robotsAllows(robots.text, 'Googlebot'),
        searchAndAnswerBots: Object.fromEntries(SEARCH_BOTS.map((b) => [b, robotsAllows(robots.text, b) ? 'allowed' : 'blocked'])),
        aiTrainingBots: Object.fromEntries(TRAINING_BOTS.map((b) => [b, robotsAllows(robots.text, b) ? 'allowed' : 'blocked'])),
        note: 'Blocking AI training bots does not affect Google Search or AI search answers. Only searchAndAnswerBots matter for visibility.',
      } : { googleCanCrawl: true, note: 'No robots.txt: everything is allowed.' }),
    },
    sitemapXml: {
      status: sitemap.status,
      present: sitemap.status >= 200 && sitemap.status < 300 && /<(urlset|sitemapindex)\b/i.test(sitemap.text),
      urls: (sitemap.text.match(/<loc>/gi) || []).length,
    },
    llmsTxt: {
      status: llms.status,
      present: okText(llms) && llms.text.trim().length > 0,
      length: okText(llms) ? llms.text.length : 0,
      firstLine: okText(llms) ? llms.text.trim().split('\n')[0].slice(0, 120) : null,
    },
  };
}
