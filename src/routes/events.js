import express from 'express';
import { validateBatch, storeBatch } from '../services/analytics/ingest.js';
import { isBot } from '../services/analytics/classify.js';

// POST /api/events (public, no login). Contract ANALIZA.md section 1.
// Mounted in index.js BEFORE the global CORS and express.json(): it has its own CORS (the
// storefront origins), its own 16 KB text body parser (navigator.sendBeacon sends text/plain)
// and its own in-memory per-IP limit. The IP is only a key in that memory map, never stored.

const router = express.Router();

const SITE_ORIGINS = ['https://susvibez.com', 'https://www.susvibez.com'];
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const allowedOrigins = () => new Set([...SITE_ORIGINS, ...list(process.env.ALLOWED_ORIGINS), ...list(process.env.EVENTS_ALLOWED_ORIGINS)]);

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    if (!allowedOrigins().has(origin)) return res.status(403).end();
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true', // sendBeacon sends credentials mode "include"
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    });
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}

// 120 requests per minute per IP, in memory (one instance on Render).
export const RATE_LIMIT = 120;
const WINDOW = 60000;
const hits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
}, WINDOW).unref();

function limit(req, res, next) {
  const key = req.ip || 'unknown';
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset <= now) { h = { n: 0, reset: now + WINDOW }; hits.set(key, h); }
  h.n++;
  if (h.n > RATE_LIMIT) {
    res.set('Retry-After', String(Math.ceil((h.reset - now) / 1000)));
    return res.status(429).end();
  }
  next();
}

const textBody = express.text({ type: () => true, limit: '16kb' });

router.options('/', cors);
router.post('/', cors, limit, textBody, (req, res) => {
  let batch;
  try {
    const raw = typeof req.body === 'string' ? req.body : '';
    let parsed;
    try { parsed = JSON.parse(raw); } catch { const e = new Error('invalid JSON'); e.status = 400; throw e; }
    batch = validateBatch(parsed);
  } catch (err) {
    return res.status(err.status || 400).json({ message: err.message });
  }
  // Reply first (the beacon does not wait for us), then write.
  res.status(204).end();
  const ua = String(req.headers['user-agent'] || '').slice(0, 400);
  if (isBot(ua)) return;
  storeBatch(batch, { ua }).catch((err) => console.error('analytics event write failed:', err.message));
});

// Body too large / unreadable: plain status, no stack.
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 400;
  res.status(status === 413 ? 413 : 400).json({ message: status === 413 ? 'payload too large' : 'bad request' });
});

export default router;
