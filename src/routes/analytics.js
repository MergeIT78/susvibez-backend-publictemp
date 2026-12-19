import express from 'express';
import { protect, adminOnly } from '../middleware/auth.js';
import { parseRange } from '../services/crm.js';
import { overview } from '../services/analytics/overview.js';
import { leads, sendRecoveryEmail } from '../services/analytics/leads.js';
import { searchReport } from '../services/analytics/gsc.js';
import { latestReport, startAiReport } from '../services/analytics/aiReport.js';

// CRM page "Analiză" (contract ANALIZA.md section 2). Admin only, same auth as /api/stats.
// from/to like /api/stats: ISO or YYYY-MM-DD (UTC day, `to` inclusive), default last 30 days.
// Every range route also returns the previous period of the same length.

const router = express.Router();
router.use(protect, adminOnly);

const fail = (res, err) => {
  if (!err.status || err.status >= 500) console.error('analytics route error:', err.message);
  res.status(err.status || 500).json({ message: err.message });
};

router.get('/overview', async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    res.json(await overview(from, to));
  } catch (err) { fail(res, err); }
});

router.get('/leads', async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    res.json(await leads(from, to));
  } catch (err) { fail(res, err); }
});

// Sent only when a person clicks "Trimite mail" in the CRM. 409 if already sent in the last 7 days.
router.post('/leads/:id/email', async (req, res) => {
  try {
    res.json(await sendRecoveryEmail(req.params.id, { by: req.user?.email || 'admin' }));
  } catch (err) { fail(res, err); }
});

router.get('/search', async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    res.json(await searchReport(from, to));
  } catch (err) { fail(res, err); }
});

router.get('/ai', async (req, res) => {
  try {
    res.json(await latestReport());
  } catch (err) { fail(res, err); }
});

// Manual run: at most once per hour, 202 right away; the CRM polls GET /ai.
router.post('/ai/run', async (req, res) => {
  try {
    const doc = await startAiReport({ trigger: 'manual', by: req.user?.email || 'admin' });
    res.status(202).json({ status: 'running', date: doc.date });
  } catch (err) {
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
    if (err.code === 'off') return res.status(409).json({ status: 'off', message: err.message });
    fail(res, err);
  }
});

export default router;
