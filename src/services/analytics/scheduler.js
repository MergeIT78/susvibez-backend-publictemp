// Timers of the Analiză feature. Started once from index.js after MongoDB connects.
// ANALYTICS_TIMERS=off disables them (local tests). Each job is off by itself when its env is missing.
//   - Search Console: every day at 05:00 UTC, and at boot when the last sync is older than 24 h.
//   - AI report: every day at AI_DAILY_HOUR_UTC:20 (default 05:20, after the GSC sync), and at boot
//     when the latest report is older than 20 h (Render restarts the instance often).
import AiReport from '../../models/AiReport.js';
import { gscConfig, gscLastSync, syncGsc } from './gsc.js';
import { aiEnabled, markStaleRuns, startAiReport } from './aiReport.js';

const DAY = 86400000;

function daily(hourUtc, minute, fn) {
  const arm = () => {
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, minute));
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    setTimeout(async () => {
      try { await fn(); } catch (err) { console.error('analytics job failed:', err.message); }
      arm();
    }, next - now).unref();
  };
  arm();
}

const aiHour = () => {
  const h = parseInt(process.env.AI_DAILY_HOUR_UTC, 10);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 5;
};

let started = false;
export function startAnalyticsJobs() {
  if (started || String(process.env.ANALYTICS_TIMERS || '').toLowerCase() === 'off') return;
  started = true;

  daily(5, 0, () => (gscConfig() ? syncGsc() : null));
  setTimeout(async () => {
    try {
      if (!gscConfig()) return;
      const last = await gscLastSync();
      if (!last || Date.now() - last.getTime() > DAY) await syncGsc();
    } catch (err) { console.error('GSC boot sync failed:', err.message); }
  }, 30000).unref();

  daily(aiHour(), 20, () => (aiEnabled() ? startAiReport({ trigger: 'daily' }) : null));
  setTimeout(async () => {
    try {
      await markStaleRuns();
      if (!aiEnabled()) return;
      const last = await AiReport.findOne().sort({ date: -1 }).select('date').lean();
      if (!last || Date.now() - new Date(last.date).getTime() > 20 * 3600000) await startAiReport({ trigger: 'boot' });
    } catch (err) { console.error('AI boot run failed:', err.message); }
  }, 120000).unref();

  console.log(`Analytics jobs: Search Console ${gscConfig() ? 'on' : 'off'}, AI report ${aiEnabled() ? 'on' : 'off'}`);
}
