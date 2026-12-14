// Generates tmp/email-preview/<type>.html|.txt + index.html using INVENTED data.
// Usage: node scripts/preview-emails.js   (no network, no DB, sends nothing)
// The logo is rendered with a placeholder absolute URL, then rewritten to the local file in
// public/email/, so the preview shows the real logo before the public URL exists.
// Extra variant: confirmation-no-images.html (no logo URL, no product photos) for the fallback.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderEmail, EMAIL_TYPES, esc } from '../src/emails/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tmp', 'email-preview');
fs.mkdirSync(outDir, { recursive: true });

const PLACEHOLDER = 'https://preview.invalid/email/';
const LOCAL = path.relative(outDir, path.join(root, 'public', 'email')) + '/';
const localize = (html) => html.split(PLACEHOLDER).join(LOCAL);

const ctx = {
  order: {
    orderNumber: 'SV-10042',
    createdAt: '2026-12-10T15:30:00Z',
    currency: 'USD',
    items: [
      { name: 'Midnight Cat Tee <script>alert(1)</script> & Co', color: 'Black', size: 'L', quantity: 1, price: 32, image: PLACEHOLDER + 'logo-240.png' },
      { name: 'Sunday Vibes Tee', color: 'White', size: 'M', quantity: 2, price: 29.5, image: '' },
    ],
    subtotal: 91, shippingCost: 0, discount: 9.1, couponCode: 'TEST10', total: 81.9,
    shippingAddress: { name: 'Jane Example', line1: '123 Sample Street', line2: 'Apt 4', city: 'Springfield', state: 'IL', postalCode: '62701', country: 'US', email: 'jane@example.com' },
    trackingNumber: '1Z999AA10123456784', trackingCarrier: 'UPS', trackingUrl: 'https://example.com/track/1Z999AA10123456784',
    receiptUrl: 'https://example.com/receipt/test',
  },
  store: { name: 'SusVibez', supportEmail: 'support@susvibez.com', siteUrl: 'https://susvibez.com', logoUrl: PLACEHOLDER + 'logo-480.png' },
  custom: { subject: 'A quick note about your order', bodyText: 'Hi Jane,\n\nWe wanted to let you know about a small delay <b>& more</b>.\nSecond line of the same paragraph.\n\nThanks for your patience.' },
};

const pages = [];
const write = (name, { subject, html, text }) => {
  fs.writeFileSync(path.join(outDir, `${name}.html`), localize(html));
  fs.writeFileSync(path.join(outDir, `${name}.txt`), text);
  pages.push({ name, subject });
};
for (const type of EMAIL_TYPES) write(type, renderEmail(type, ctx));
write('confirmation-no-images', renderEmail('confirmation', {
  ...ctx,
  store: { ...ctx.store, logoUrl: '' },
  order: { ...ctx.order, items: ctx.order.items.map((i) => ({ ...i, image: '' })) },
}));

const cards = pages.map((l) => `<section style="margin:0 0 32px"><h2 style="font:700 16px Arial,sans-serif;margin:0 0 4px">${esc(l.name)}</h2>
<p style="font:14px Arial,sans-serif;margin:0 0 8px;color:#555">Subject: ${esc(l.subject)} | <a href="${l.name}.html">open</a> | <a href="${l.name}.txt">text</a></p>
<div style="display:inline-block;vertical-align:top;margin:0 16px 0 0"><div style="font:12px Arial,sans-serif;color:#777">desktop 680px</div><iframe src="${l.name}.html" style="width:680px;height:900px;border:1px solid #ccc;background:#fff" title="${esc(l.name)} desktop"></iframe></div>
<div style="display:inline-block;vertical-align:top"><div style="font:12px Arial,sans-serif;color:#777">phone 375px</div><iframe src="${l.name}.html" style="width:375px;height:900px;border:1px solid #ccc;background:#fff" title="${esc(l.name)} phone"></iframe></div></section>`).join('\n');
fs.writeFileSync(path.join(outDir, 'index.html'), `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Email preview</title></head><body style="margin:24px;background:#eee">${cards}</body></html>`);
console.log(`Wrote ${pages.length} emails + index.html to ${outDir}`);
