// Mail templates for SusVibez order emails.
// renderEmail(type, ctx) -> { subject, html, text }
// Pure functions: no I/O, no DB, no sending. Amounts are only formatted, never calculated.

const ACCENT = '#D59889';
const FONT = "Barlow, 'Segoe UI', Helvetica, Arial, sans-serif";
const TYPES = ['confirmation', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded', 'custom'];

// ---------- helpers ----------
export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function money(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(n);
  } catch {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  }
}

function dateStr(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(dt);
}

function safeUrl(u) {
  const s = String(u ?? '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function firstName(order) {
  const n = String(order?.shippingAddress?.name ?? '').trim();
  return n ? n.split(/\s+/)[0] : '';
}

function hello(order) {
  const f = firstName(order);
  return f ? `Hi ${f},` : 'Hi there,';
}

function orderRef(order) {
  return order?.orderNumber ? `#${order.orderNumber}` : '';
}

function normalize(ctx) {
  const c = ctx || {};
  const store = Object.assign({ name: 'SusVibez', supportEmail: 'support@susvibez.com', siteUrl: 'https://susvibez.com', logoUrl: '' }, c.store || {});
  const order = Object.assign({ items: [], shippingAddress: {} }, c.order || {});
  order.items = Array.isArray(order.items) ? order.items : [];
  order.shippingAddress = order.shippingAddress || {};
  return { store, order, custom: c.custom || {} };
}

// ---------- html building blocks ----------
function p(html) {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:24px;color:#111111;">${html}</p>`;
}

function h1(text) {
  return `<h1 style="margin:0 0 16px;font-family:'Barlow Condensed',Barlow,'Arial Narrow',Arial,sans-serif;font-size:30px;line-height:34px;font-weight:700;color:#000000;text-transform:uppercase;">${esc(text)}</h1>`;
}

function button(label, url) {
  const u = safeUrl(url);
  if (!u) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>
<td align="center" bgcolor="${ACCENT}" style="background-color:${ACCENT};border-radius:6px;">
<a href="${esc(u)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;color:#000000;text-decoration:none;border-radius:6px;">${esc(label)}</a>
</td></tr></table>`;
}

function itemsTable(order) {
  if (!order.items.length) return '';
  const cur = order.currency;
  const rows = order.items.map((it) => {
    const meta = [it.color, it.size].filter(Boolean).map(esc).join(' / ');
    const qty = Number(it.quantity) || 1;
    const img = safeUrl(it.image)
      ? `<img src="${esc(safeUrl(it.image))}" width="64" height="64" alt="${esc(it.name)}" style="display:block;width:64px;height:64px;border:0;border-radius:4px;object-fit:cover;">`
      : '';
    return `<tr>
<td width="76" valign="top" style="padding:12px 12px 12px 0;border-bottom:1px solid #e6e6e6;">${img}</td>
<td valign="top" style="padding:12px 8px 12px 0;border-bottom:1px solid #e6e6e6;font-family:${FONT};font-size:15px;line-height:21px;color:#111111;">
<strong>${esc(it.name)}</strong>${meta ? `<br><span style="color:#555555;">${meta}</span>` : ''}<br><span style="color:#555555;">Qty ${qty}</span></td>
<td valign="top" align="right" style="padding:12px 0;border-bottom:1px solid #e6e6e6;font-family:${FONT};font-size:15px;line-height:21px;color:#111111;white-space:nowrap;">${esc(money(it.price, cur))}</td>
</tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;">${rows}</table>`;
}

function totalRow(label, value, strong) {
  const w = strong ? 'font-weight:700;font-size:17px;' : 'font-size:15px;';
  return `<tr><td style="padding:4px 0;font-family:${FONT};${w}color:#111111;">${esc(label)}</td><td align="right" style="padding:4px 0;font-family:${FONT};${w}color:#111111;">${esc(value)}</td></tr>`;
}

function totalsTable(order) {
  const cur = order.currency;
  const rows = [];
  if (order.subtotal != null) rows.push(totalRow('Subtotal', money(order.subtotal, cur)));
  if (Number(order.discount) > 0) rows.push(totalRow(order.couponCode ? `Discount (${order.couponCode})` : 'Discount', '-' + money(order.discount, cur)));
  if (order.shippingCost != null) rows.push(totalRow('Shipping', Number(order.shippingCost) === 0 ? 'Free' : money(order.shippingCost, cur)));
  if (order.total != null) rows.push(totalRow('Total', money(order.total, cur), true));
  if (!rows.length) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;">${rows.join('')}</table>`;
}

function addressLines(a) {
  const cityLine = [a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [a.name, a.line1, a.line2, cityLine, a.country].filter((x) => x && String(x).trim());
}

function addressBlock(order) {
  const lines = addressLines(order.shippingAddress);
  if (!lines.length) return '';
  return `<p style="margin:0 0 4px;font-family:${FONT};font-size:13px;line-height:18px;font-weight:700;color:#555555;text-transform:uppercase;">Shipping to</p>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:#111111;">${lines.map(esc).join('<br>')}</p>`;
}

function supportLine(store) {
  const e = esc(store.supportEmail);
  return p(`Questions? Just reply to this email or write to <a href="mailto:${e}" style="color:#000000;font-weight:700;">${e}</a>. A real person will get back to you.`);
}

function layout({ store, preheader, body }) {
  const name = esc(store.name);
  const logo = safeUrl(store.logoUrl)
    ? `<img src="${esc(safeUrl(store.logoUrl))}" height="36" alt="${name}" style="display:inline-block;height:36px;border:0;">`
    : `<span style="font-family:'Barlow Condensed',Barlow,'Arial Narrow',Arial,sans-serif;font-size:30px;line-height:36px;font-weight:800;letter-spacing:2px;color:#ffffff;text-transform:uppercase;">${name}</span>`;
  const site = safeUrl(store.siteUrl);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${name}</title>
</head>
<body style="margin:0;padding:0;background-color:#f2f2f2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f2f2f2;font-size:1px;line-height:1px;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f2f2f2" style="background-color:#f2f2f2;">
<tr><td align="center" style="padding:16px 8px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border-radius:8px;">
<tr><td align="center" bgcolor="#000000" style="background-color:#000000;padding:24px 24px;border-radius:8px 8px 0 0;">${site ? `<a href="${esc(site)}" target="_blank" style="text-decoration:none;">${logo}</a>` : logo}</td></tr>
<tr><td style="height:4px;line-height:4px;font-size:4px;background-color:${ACCENT};" bgcolor="${ACCENT}">&nbsp;</td></tr>
<tr><td style="padding:32px 24px 16px;">${body}</td></tr>
<tr><td style="padding:16px 24px 24px;border-top:1px solid #e6e6e6;">
<p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:#666666;text-align:center;">${name}${site ? ` &middot; <a href="${esc(site)}" style="color:#666666;">${esc(site.replace(/^https?:\/\//i, ''))}</a>` : ''}<br>You are receiving this email because of an order placed at ${name}.</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ---------- text building blocks ----------
function textItems(order) {
  return order.items.map((it) => {
    const meta = [it.color, it.size].filter(Boolean).join(' / ');
    return `- ${it.name}${meta ? ` (${meta})` : ''} x${Number(it.quantity) || 1}  ${money(it.price, order.currency)}`;
  }).join('\n');
}

function textTotals(order) {
  const cur = order.currency;
  const l = [];
  if (order.subtotal != null) l.push(`Subtotal: ${money(order.subtotal, cur)}`);
  if (Number(order.discount) > 0) l.push(`Discount${order.couponCode ? ` (${order.couponCode})` : ''}: -${money(order.discount, cur)}`);
  if (order.shippingCost != null) l.push(`Shipping: ${Number(order.shippingCost) === 0 ? 'Free' : money(order.shippingCost, cur)}`);
  if (order.total != null) l.push(`Total: ${money(order.total, cur)}`);
  return l.join('\n');
}

function textFooter(store) {
  return `Questions? Reply to this email or write to ${store.supportEmail}.\n\n${store.name}${safeUrl(store.siteUrl) ? ' | ' + store.siteUrl : ''}`;
}

// ---------- per-type content ----------
// Each returns { subject, preheader, title, paras: [html], textParas: [string], button?, showOrder, showAddress }
function content(type, { store, order, custom }) {
  const ref = orderRef(order);
  const refSp = ref ? ` ${ref}` : '';
  const hi = hello(order);
  const placed = dateStr(order.createdAt);
  const tracking = order.trackingNumber ? String(order.trackingNumber) : '';
  const carrier = order.trackingCarrier ? String(order.trackingCarrier) : '';

  switch (type) {
    case 'confirmation':
      return {
        subject: `Order${refSp} confirmed`,
        preheader: 'We got your order. Here is what you ordered.',
        title: 'Order confirmed',
        paras: [esc(hi), `Thanks for your order${placed ? ` on ${esc(placed)}` : ''}. We have it, and you will get another email when it ships.`],
        textParas: [hi, `Thanks for your order${placed ? ` on ${placed}` : ''}. We have it, and you will get another email when it ships.`],
        showOrder: true, showAddress: true,
      };
    case 'processing':
      return {
        subject: `We are preparing your order${refSp}`,
        preheader: 'Your order is being prepared.',
        title: 'Your order is being prepared',
        paras: [esc(hi), 'Your order is being prepared. Next up is shipping, and we will email you the tracking details as soon as it is on the way.'],
        textParas: [hi, 'Your order is being prepared. Next up is shipping, and we will email you the tracking details as soon as it is on the way.'],
        showOrder: true, showAddress: true,
      };
    case 'shipped': {
      const trackBits = [];
      if (carrier) trackBits.push(`Carrier: <strong>${esc(carrier)}</strong>`);
      if (tracking) trackBits.push(`Tracking number: <strong>${esc(tracking)}</strong>`);
      return {
        subject: `Your order${refSp} is on its way`,
        preheader: tracking ? `Tracking number ${tracking}` : 'Your order has shipped.',
        title: 'Your order is on its way',
        paras: [
          esc(hi),
          'Good news, your order has shipped.' + (safeUrl(order.trackingUrl) ? ' Use the button below to follow it.' : ''),
          ...(trackBits.length ? [trackBits.join('<br>')] : []),
        ],
        textParas: [
          hi,
          'Good news, your order has shipped.',
          [carrier && `Carrier: ${carrier}`, tracking && `Tracking number: ${tracking}`, safeUrl(order.trackingUrl) && `Track your order: ${order.trackingUrl}`].filter(Boolean).join('\n'),
        ].filter(Boolean),
        button: { label: 'Track your order', url: order.trackingUrl },
        afterButton: ['Tracking updates can take a little while to show up after the label is created.'],
        showOrder: true, showAddress: true,
      };
    }
    case 'delivered':
      return {
        subject: `Your order${refSp} was delivered`,
        preheader: 'Your order has been delivered.',
        title: 'Delivered',
        paras: [esc(hi), 'Our carrier marked your order as delivered. We hope you love it. If something is not right, tell us and we will sort it out.'],
        textParas: [hi, 'Our carrier marked your order as delivered. We hope you love it. If something is not right, tell us and we will sort it out.'],
        showOrder: true, showAddress: false,
      };
    case 'cancelled':
      return {
        subject: `Your order${refSp} was cancelled`,
        preheader: 'Your order has been cancelled.',
        title: 'Your order was cancelled',
        paras: [esc(hi), `We are sorry, your order${esc(refSp)} has been cancelled. If you were charged, the payment will be returned to your original payment method.`, 'If you did not ask for this, or you would like to order again, reach out and we will help.'],
        textParas: [hi, `We are sorry, your order${refSp} has been cancelled. If you were charged, the payment will be returned to your original payment method.`, 'If you did not ask for this, or you would like to order again, reach out and we will help.'],
        showOrder: true, showAddress: false,
      };
    case 'refunded':
      return {
        subject: `Your refund${refSp ? ` for order${refSp}` : ''} is on its way`,
        preheader: order.total != null ? `Refund of ${money(order.total, order.currency)}` : 'Your refund has been issued.',
        title: 'Your refund was issued',
        paras: [
          esc(hi),
          `We are sorry things did not work out. We have issued a refund for your order${esc(refSp)} to your original payment method.`,
          'Depending on your bank or card issuer, it can take a few business days to show up on your statement.',
        ],
        textParas: [
          hi,
          `We are sorry things did not work out. We have issued a refund for your order${refSp} to your original payment method.`,
          'Depending on your bank or card issuer, it can take a few business days to show up on your statement.',
        ],
        showOrder: true, showAddress: false,
      };
    case 'custom': {
      const body = String(custom.bodyText ?? '').replace(/\r\n?/g, '\n').trim();
      const blocks = body ? body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean) : [];
      return {
        subject: String(custom.subject || '').trim() || `A message from ${store.name}`,
        preheader: (blocks[0] || '').replace(/\s+/g, ' ').slice(0, 100),
        title: '',
        paras: blocks.map((b) => esc(b).replace(/\n/g, '<br>')),
        textParas: blocks,
        showOrder: false, showAddress: false,
        noSupport: false,
      };
    }
    default:
      throw new Error(`Unknown email type: ${type}`);
  }
}

export function renderEmail(type, ctx) {
  if (!TYPES.includes(type)) throw new Error(`Unknown email type: ${type}`);
  const n = normalize(ctx);
  const { store, order } = n;
  const c = content(type, n);

  let body = '';
  if (c.title) body += h1(c.title);
  body += c.paras.map(p).join('');
  if (c.button) body += button(c.button.label, c.button.url);
  if (c.afterButton) body += c.afterButton.map((t) => `<p style="margin:0 0 16px;font-family:${FONT};font-size:13px;line-height:19px;color:#666666;">${esc(t)}</p>`).join('');
  if (c.showOrder && order.items.length) {
    body += `<p style="margin:8px 0 4px;font-family:${FONT};font-size:13px;line-height:18px;font-weight:700;color:#555555;text-transform:uppercase;">Order${esc(orderRef(order) ? ' ' + orderRef(order) : '')}</p>`;
    body += itemsTable(order) + totalsTable(order);
  }
  if (c.showAddress) body += addressBlock(order);
  body += supportLine(store);

  const html = layout({ store, preheader: c.preheader, body });

  const t = [];
  if (c.title) t.push(c.title.toUpperCase());
  t.push(...c.textParas);
  if (c.showOrder && order.items.length) {
    t.push(`ORDER${orderRef(order) ? ' ' + orderRef(order) : ''}\n${textItems(order)}\n\n${textTotals(order)}`);
  }
  if (c.showAddress) {
    const lines = addressLines(order.shippingAddress);
    if (lines.length) t.push(`SHIPPING TO\n${lines.join('\n')}`);
  }
  t.push(textFooter(store));

  return { subject: c.subject, html, text: t.join('\n\n') + '\n' };
}

export const EMAIL_TYPES = TYPES;
export default renderEmail;
