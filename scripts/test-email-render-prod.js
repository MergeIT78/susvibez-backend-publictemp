// D6 (CRM-fix, 14.12): if src/emails/index.js cannot be loaded in PRODUCTION, the server must not
// fall back to the stub templates. It refuses to send, the emailLog entry is 'failed' with the
// reason, and the error is logged clearly. Outside production the stub is still used (dev only).
//
//   node scripts/test-email-render-prod.js
//
// Simulates the broken module with a Node resolve hook (no test switch in the server code).
// Needs the LOCAL dev database only for the Settings read; writes nothing (the order id is invented,
// so the emailLog $push matches no document). Refuses to run with EMAIL_USER set (no real mail).
import 'dotenv/config';
import { registerHooks } from 'node:module';
import { readdir, unlink } from 'fs/promises';
import { join } from 'path';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI || '';
const host = (uri.match(/^mongodb:\/\/(?:[^@/]*@)?([^/:?,]+)/) || [])[1];
if (!['127.0.0.1', 'localhost'].includes(host) || process.env.EMAIL_USER) {
  console.error('Refusing: runs only on a local database and without EMAIL_USER.');
  process.exit(1);
}

// Every import of src/emails/index.js now fails while loading, as a broken deploy would.
registerHooks({
  resolve(specifier, context, next) {
    if (/emails\/index\.js$/.test(specifier) && /services\/emailRender\.js$/.test(context.parentURL || '')) {
      return { url: 'data:text/javascript,throw new Error("simulated: email templates failed to load")', shortCircuit: true };
    }
    return next(specifier, context);
  },
});

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); } else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

const { sendOrderEmail, renderOrderEmail } = await import('../src/services/orderEmail.js');
const { OUTBOX_DIR } = await import('../src/services/mailer.js');
await mongoose.connect(uri);

const order = {
  _id: new mongoose.Types.ObjectId(), orderNumber: `SV-D6TEST${Date.now().toString(36).toUpperCase()}`,
  currency: 'USD', items: [], subtotal: 0, shipping: 0, discount: 0, total: 0,
  shippingAddress: { firstName: 'D6', lastName: 'Test', email: 'd6-test@example.com' },
};

const errors = [];
const origError = console.error;
console.error = (...a) => { errors.push(a.join(' ')); };
const before = new Set(await readdir(OUTBOX_DIR).catch(() => []));
let entry;
try {
  process.env.NODE_ENV = 'production';
  entry = await sendOrderEmail(order, 'processing', { by: 'd6-test' });
} finally {
  console.error = origError;
}
const newFiles = (await readdir(OUTBOX_DIR).catch(() => [])).filter((f) => !before.has(f));

ok(entry?.status === 'failed', `production + broken templates -> emailLog status 'failed' (got ${entry?.status})`);
ok(/template/i.test(entry?.error || '') && /not sent|refus/i.test(entry?.error || ''), 'the failed entry carries the reason', entry?.error);
ok(newFiles.length === 0, 'nothing delivered (no stub mail, no outbox file)');
ok(errors.some((e) => /EMAIL TEMPLATES/.test(e) && /production/i.test(e)), 'a clear error is logged', JSON.stringify(errors).slice(0, 200));

process.env.NODE_ENV = 'development';
const dev = await renderOrderEmail(order, 'processing').catch((e) => ({ error: e.message }));
ok(typeof dev?.subject === 'string' && dev.subject.length > 0, 'outside production the stub still renders (dev fallback kept)');

for (const f of newFiles) await unlink(join(OUTBOX_DIR, f)).catch(() => {});
await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
