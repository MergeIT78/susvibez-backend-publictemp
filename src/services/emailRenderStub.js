// TEMPORARY stand-in for src/emails/index.js (owned by the Mail lane). Used only while the real
// template module is missing, so the server can be tested end to end. Same signature:
//   renderEmail(type, ctx) -> { subject, html, text }
// Deliberately plain. Every value from ctx is escaped; amounts are only formatted.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, cur) => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD' }).format(Number(n) || 0); }
  catch { return `${Number(n || 0).toFixed(2)} ${cur || ''}`.trim(); }
};

const HEADLINES = {
  confirmation: (o) => [`Order confirmed #${o.orderNumber}`, 'Thanks for your order. We are getting it ready.'],
  processing:   (o) => [`Your order #${o.orderNumber} is being made`, 'Your items are now in production.'],
  shipped:      (o) => [`Your order #${o.orderNumber} has shipped`, 'Your order is on its way.'],
  delivered:    (o) => [`Your order #${o.orderNumber} was delivered`, 'Your order has been delivered. Enjoy.'],
  cancelled:    (o) => [`Your order #${o.orderNumber} was cancelled`, 'Your order has been cancelled.'],
  refunded:     (o) => [`Your refund for order #${o.orderNumber}`, 'Your payment has been refunded.'],
};

export function renderEmail(type, ctx = {}) {
  const o = ctx.order || {};
  const store = ctx.store || {};
  let subject, intro;
  if (type === 'custom') {
    subject = String(ctx.custom?.subject || `About your order #${o.orderNumber}`);
    intro = String(ctx.custom?.bodyText || '');
  } else {
    const h = HEADLINES[type];
    if (!h) throw new Error(`Unknown email type: ${type}`);
    [subject, intro] = h(o);
  }

  const lines = (o.items || []).map((i) => `${i.quantity} x ${i.name} (${[i.color, i.size].filter(Boolean).join(' / ')}) ${money(i.price, o.currency)}`);
  const tracking = o.trackingNumber ? `Tracking: ${o.trackingCarrier ? o.trackingCarrier + ' ' : ''}${o.trackingNumber}${o.trackingUrl ? ' ' + o.trackingUrl : ''}` : '';
  const textParts = [intro, '', `Order #${o.orderNumber}`, ...lines, `Total: ${money(o.total, o.currency)}`, tracking, '', `${store.name || 'SusVibez'} | ${store.supportEmail || ''}`];
  const text = textParts.filter((l, idx) => l !== '' || idx > 0).join('\n');

  const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%"><tr><td>
<h2>${esc(subject)}</h2>
<p style="white-space:pre-line">${esc(intro)}</p>
<p>Order #${esc(o.orderNumber)}</p>
<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
<p><strong>Total: ${esc(money(o.total, o.currency))}</strong></p>
${tracking ? `<p>${esc(tracking)}</p>` : ''}
<p style="color:#888">${esc(store.name || 'SusVibez')} | ${esc(store.supportEmail || '')}</p>
</td></tr></table></body></html>`;

  return { subject, html, text };
}
