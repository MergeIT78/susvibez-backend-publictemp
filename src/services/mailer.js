// Delivery rules for every customer email (forma.md C):
//  - EMAIL_REDIRECT_TO set  -> the mail goes ONLY there, subject prefixed "[TEST → <real recipient>]".
//  - RESEND_API_KEY set      -> sent over HTTPS (Resend); otherwise SMTP with EMAIL_USER / EMAIL_PASS.
//  - neither is set          -> nothing is sent; the HTML is written to tmp/outbox/ and the status is 'skipped'.
//  - otherwise              -> SMTP (same server as services/email.js).
// Returns { status: 'sent'|'failed'|'skipped', error, subject, redirected } and never throws.
// `subject` is the subject actually used (with the "[TEST → ...]" prefix when redirected), so the
// emailLog tells the truth about where the mail went (D3, CRM-fix 14.12).
import nodemailer from 'nodemailer';
import { mkdir, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUTBOX_DIR = join(ROOT, 'tmp', 'outbox');

let _transporter = null;
function transporter() {
  if (!_transporter) {
    _transporter = nodemailer.createTransport({
      host: 'mail.privateemail.com',
      port: 587,
      secure: false,
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
      // Checkout awaits the confirmation email: nodemailer's 2-minute default would hold the customer.
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    });
  }
  return _transporter;
}

const safe = (s) => String(s || 'x').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SUPPORT = () => process.env.SUPPORT_EMAIL || 'support@susvibez.com';

/** True when mail can really leave the server. Read at call time, like every env var here. */
export const hasTransport = () => Boolean(process.env.RESEND_API_KEY || process.env.EMAIL_USER);

/** Resend over HTTPS. Preferred: Render's free plan blocks outbound SMTP (ports 25/465/587). */
async function sendViaResend({ to, subject, html, text }) {
  const res = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || 'SusVibez <support@susvibez.com>',
      to: [to], reply_to: SUPPORT(), subject, html, text: text || undefined,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return;
  const body = await res.json().catch(() => ({}));
  throw new Error(`Resend ${res.status}: ${body.message || 'request failed'}`);
}

export async function deliverEmail({ to, subject, html, text, type, orderNumber }) {
  const redirect = (process.env.EMAIL_REDIRECT_TO || '').trim();
  const finalTo = redirect || to;
  const finalSubject = redirect ? `[TEST → ${to}] ${subject}` : subject;

  if (!to) return { status: 'skipped', error: 'no recipient address', subject, redirected: false };
  const redirected = Boolean(redirect);

  if (!hasTransport()) {
    try {
      await mkdir(OUTBOX_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = join(OUTBOX_DIR, `${stamp}-${safe(type)}-${safe(orderNumber)}.html`);
      const header = `<!-- outbox: no mail transport set, nothing was sent -->\n<!-- to: ${esc(finalTo)} | subject: ${esc(finalSubject)} -->\n`;
      await writeFile(file, header + html, 'utf8');
      return { status: 'skipped', error: 'EMAIL_USER not set: written to tmp/outbox', subject: finalSubject, redirected, file };
    } catch (err) {
      return { status: 'failed', error: `outbox write failed: ${err.message}`, subject: finalSubject, redirected };
    }
  }

  try {
    if (process.env.RESEND_API_KEY) {
      await sendViaResend({ to: finalTo, subject: finalSubject, html, text });
      return { status: 'sent', error: '', subject: finalSubject, redirected };
    }
    await transporter().sendMail({
      from: `"SusVibez" <${process.env.EMAIL_USER}>`,
      replyTo: SUPPORT(),
      to: finalTo,
      subject: finalSubject,
      html,
      text: text || undefined,
    });
    return { status: 'sent', error: '', subject: finalSubject, redirected };
  } catch (err) {
    return { status: 'failed', error: String(err.message || err).slice(0, 300), subject: finalSubject, redirected };
  }
}
