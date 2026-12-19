// Mail templates for SusVibez order emails (CRM-v2 design).
// renderEmail(type, ctx) -> { subject, html, text }   (contract: .echipa/rapoarte/CRM/forma.md A + E)
// Pure functions: no I/O, no DB, no sending. Amounts are only formatted, never calculated.
// Email-safe HTML: tables, inline styles, 600px, no flexbox/grid, no external CSS, no JS,
// no required background images. The <style> block in <head> is only a progressive enhancement
// for phones (clients that drop it still get a working layout).

const TYPES = ['confirmation', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded', 'custom'];
const SUPPORT_DEFAULT = 'support@susvibez.com';

// Colours (design.md tokens, light theme)
const C = {
  bg: '#F5F4F0',
  card: '#FFFFFF',
  card2: '#FAF9F6',
  line: '#E8E4DC',
  ink: '#1D1B17',
  ink2: '#57534B',
  ink3: '#6B665C',
  chip: '#EFEDE7',
  acc: '#D59889', // background only; text on it is always C.ink
  accT: '#9C452C', // accent-coloured text / links
  accS: '#FAEAE5',
  black: '#111111',
  onBlack2: '#BDB8AD',
};
const FONT = "Barlow, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const FONT_D = "'Barlow Condensed', 'Arial Narrow', 'Helvetica Neue', Helvetica, Arial, sans-serif";

// Company details: the same line the storefront footer already shows (susvibez-website/js/components.js).
const COMPANY_LINE = 'JOY MEDIA ORIGINAL SRL &middot; CUI 41608723 &middot; Reg. Com. J32/1683/2019';
const COMPANY_TEXT = 'JOY MEDIA ORIGINAL SRL, CUI 41608723, Reg. Com. J32/1683/2019';

const STEPS = ['Confirmed', 'In production', 'Shipped', 'Delivered'];
const STEP_OF = { confirmation: 0, processing: 1, shipped: 2, delivered: 3 };

// ---------- helpers ----------
export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hasNum(v) {
  return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
}

export function money(amount, currency) {
  if (!hasNum(amount)) return '';
  const n = Number(amount);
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
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}

function safeEmail(e) {
  const s = String(e ?? '').trim();
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) ? s : SUPPORT_DEFAULT;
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
  const store = Object.assign({ name: 'SusVibez', supportEmail: SUPPORT_DEFAULT, siteUrl: 'https://susvibez.com', logoUrl: '' }, c.store || {});
  store.name = String(store.name || 'SusVibez');
  store.supportEmail = safeEmail(store.supportEmail);
  const order = Object.assign({ items: [], shippingAddress: {} }, c.order || {});
  order.items = Array.isArray(order.items) ? order.items : [];
  order.shippingAddress = order.shippingAddress || {};
  return { store, order, custom: c.custom || {} };
}

function siteLabel(url) {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

// ---------- html building blocks ----------
const td = (style) => `font-family:${FONT};${style}`;

function eyebrow(text) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;"><tr>
<td bgcolor="${C.acc}" style="background-color:${C.acc};border-radius:3px;padding:5px 10px;${td(`font-size:12px;line-height:14px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${C.ink};`)}">${esc(text)}</td>
</tr></table>`;
}

function h1(text) {
  return `<h1 class="sv-h1" style="margin:0 0 16px;font-family:${FONT_D};font-size:36px;line-height:38px;font-weight:800;letter-spacing:0.5px;text-transform:uppercase;color:${C.ink};">${esc(text)}</h1>`;
}

function p(html, extra = '') {
  return `<p style="margin:0 0 14px;${td(`font-size:16px;line-height:25px;color:${C.ink2};${extra}`)}">${html}</p>`;
}

function sectionTitle(left, right = '') {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0;"><tr>
<td style="padding:0 0 10px;border-bottom:2px solid ${C.ink};${td(`font-size:13px;line-height:16px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${C.ink};`)}">${left}</td>
<td align="right" style="padding:0 0 10px;border-bottom:2px solid ${C.ink};${td(`font-size:13px;line-height:16px;color:${C.ink3};`)}">${right}</td>
</tr></table>`;
}

function button(label, url) {
  const u = safeUrl(url);
  if (!u) return '';
  return `<table role="presentation" class="sv-btn" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 8px;"><tr>
<td align="center" bgcolor="${C.acc}" style="background-color:${C.acc};border-radius:4px;">
<a href="${esc(u)}" target="_blank" style="display:inline-block;padding:15px 32px;${td(`font-size:15px;line-height:18px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.ink};text-decoration:none;border-radius:4px;`)}">${esc(label)}</a>
</td></tr></table>`;
}

// Four segments; done = dark, current = accent, still to come = light line.
function progress(step) {
  if (step === undefined) return '';
  const cells = STEPS.map((label, i) => {
    const bar = i < step ? C.ink : i === step ? C.acc : C.line;
    const color = i === step ? C.ink : i < step ? C.ink2 : C.ink3;
    const weight = i === step ? '700' : '500';
    const pad = i === STEPS.length - 1 ? '0' : '0 6px 0 0';
    return `<td width="25%" valign="top" style="padding:${pad};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="4" bgcolor="${bar}" style="height:4px;line-height:4px;font-size:4px;background-color:${bar};border-radius:2px;">&nbsp;</td></tr>
<tr><td style="padding:8px 0 0;${td(`font-size:12px;line-height:15px;font-weight:${weight};letter-spacing:0.5px;text-transform:uppercase;color:${color};`)}">${esc(label)}</td></tr></table>
</td>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px;"><tr>${cells}</tr></table>`;
}

function infoBox(rowsHtml) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr>
<td bgcolor="${C.card2}" style="background-color:${C.card2};border:1px solid ${C.line};border-radius:6px;padding:14px 18px;">${rowsHtml}</td>
</tr></table>`;
}

function kv(label, valueHtml) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="top" style="padding:5px 10px 5px 0;${td(`font-size:12px;line-height:20px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:${C.ink3};white-space:nowrap;`)}">${esc(label)}</td>
<td valign="top" align="right" style="padding:5px 0;${td(`font-size:15px;line-height:20px;font-weight:700;color:${C.ink};word-break:break-all;`)}">${valueHtml}</td>
</tr></table>`;
}

function itemImage(it) {
  const u = safeUrl(it.image);
  if (u) {
    return `<img src="${esc(u)}" width="72" height="72" alt="${esc(it.name)}" style="display:block;width:72px;height:72px;border:0;border-radius:4px;object-fit:cover;background-color:${C.chip};${td(`font-size:10px;color:${C.ink3};`)}">`;
  }
  return `<table role="presentation" width="72" cellpadding="0" cellspacing="0" border="0"><tr><td width="72" height="72" align="center" valign="middle" bgcolor="${C.chip}" style="width:72px;height:72px;background-color:${C.chip};border-radius:4px;font-family:${FONT_D};font-size:14px;line-height:16px;font-weight:800;letter-spacing:1px;color:${C.ink3};">SV</td></tr></table>`;
}

function itemsTable(order) {
  const cur = order.currency;
  const rows = order.items.map((it) => {
    const qty = Number(it.quantity) || 1;
    const meta = [
      it.color ? `Color: ${esc(it.color)}` : '',
      it.size ? `Size: ${esc(it.size)}` : '',
      `Qty: ${esc(qty)}`,
    ].filter(Boolean).join(' &nbsp;&middot;&nbsp; ');
    const price = money(it.price, cur);
    return `<tr>
<td width="72" valign="top" style="padding:16px 14px 16px 0;border-bottom:1px solid ${C.line};">${itemImage(it)}</td>
<td valign="top" style="padding:16px 10px 16px 0;border-bottom:1px solid ${C.line};">
<div style="${td(`font-size:16px;line-height:21px;font-weight:700;color:${C.ink};`)}">${esc(it.name)}</div>
<div style="padding-top:5px;${td(`font-size:13px;line-height:19px;color:${C.ink2};`)}">${meta}</div>
</td>
<td valign="top" align="right" style="padding:16px 0;border-bottom:1px solid ${C.line};white-space:nowrap;">
<div style="${td(`font-size:16px;line-height:21px;font-weight:700;color:${C.ink};`)}">${esc(price)}</div>
${qty > 1 && price ? `<div style="padding-top:5px;${td(`font-size:12px;line-height:16px;color:${C.ink3};`)}">each</div>` : ''}
</td>
</tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0;">${rows}</table>`;
}

function totalRow(labelHtml, value, kind) {
  if (kind === 'total') {
    return `<tr><td style="padding:14px 0 0;border-top:2px solid ${C.ink};${td(`font-size:14px;line-height:20px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${C.ink};`)}">${labelHtml}</td>
<td align="right" style="padding:14px 0 0;border-top:2px solid ${C.ink};font-family:${FONT_D};font-size:26px;line-height:28px;font-weight:800;color:${C.ink};white-space:nowrap;">${esc(value)}</td></tr>`;
  }
  const color = kind === 'discount' ? C.accT : C.ink2;
  return `<tr><td style="padding:0 0 8px;${td(`font-size:15px;line-height:20px;color:${C.ink2};`)}">${labelHtml}</td>
<td align="right" style="padding:0 0 8px;${td(`font-size:15px;line-height:20px;font-weight:600;color:${color};white-space:nowrap;`)}">${esc(value)}</td></tr>`;
}

function totalsTable(order) {
  const cur = order.currency;
  const rows = [];
  if (hasNum(order.subtotal)) rows.push(totalRow('Subtotal', money(order.subtotal, cur)));
  if (Number(order.discount) > 0) {
    rows.push(totalRow(order.couponCode ? `Discount <span style="color:${C.ink3};">(${esc(order.couponCode)})</span>` : 'Discount', '-' + money(order.discount, cur), 'discount'));
  }
  if (hasNum(order.shippingCost)) rows.push(totalRow('Shipping', Number(order.shippingCost) === 0 ? 'Free' : money(order.shippingCost, cur)));
  if (hasNum(order.total)) rows.push(totalRow('Total', money(order.total, cur), 'total'));
  if (!rows.length) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0;">${rows.join('')}</table>`;
}

function orderSummary(order) {
  if (!order.items.length && !hasNum(order.total)) return '';
  const ref = orderRef(order);
  const placed = dateStr(order.createdAt);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:30px 0 0;"><tr><td>
${sectionTitle(`Order${ref ? ' ' + esc(ref) : ''}`, placed ? esc(placed) : '')}
${order.items.length ? itemsTable(order) : ''}
${totalsTable(order)}
</td></tr></table>`;
}

function addressLines(a) {
  const cityLine = [a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [a.name, a.line1, a.line2, cityLine, a.country].filter((x) => x && String(x).trim());
}

function addressBlock(order) {
  const lines = addressLines(order.shippingAddress);
  if (!lines.length) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:30px 0 0;"><tr><td>
${sectionTitle('Shipping to')}
<p style="margin:12px 0 0;${td(`font-size:15px;line-height:23px;color:${C.ink2};`)}">${lines.map(esc).join('<br>')}</p>
</td></tr></table>`;
}

function helpBlock(store) {
  const e = esc(store.supportEmail);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:32px 0 0;"><tr>
<td bgcolor="${C.accS}" style="background-color:${C.accS};border-radius:6px;padding:18px 20px;">
<p style="margin:0 0 4px;${td(`font-size:13px;line-height:16px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${C.ink};`)}">Need a hand?</p>
<p style="margin:0;${td(`font-size:15px;line-height:23px;color:${C.ink2};`)}">Reply to this email or write to <a href="mailto:${e}" style="color:${C.accT};font-weight:700;text-decoration:underline;">${e}</a>. A real person reads every message.</p>
</td></tr></table>`;
}

function header(store, ref) {
  const name = esc(store.name);
  const site = safeUrl(store.siteUrl);
  const logoSrc = safeUrl(store.logoUrl);
  // The logo file is flattened on white (no transparency), so it stays visible in dark-mode clients.
  // Alt text is styled so the header still reads as a brand mark when images are blocked.
  const logo = logoSrc
    ? `<img src="${esc(logoSrc)}" width="80" height="80" alt="SusVibez" style="display:block;width:80px;height:80px;border:0;outline:none;text-decoration:none;font-family:${FONT_D};font-size:14px;font-weight:800;color:${C.ink};">`
    : '';
  const wrap = (html) => (site ? `<a href="${esc(site)}" target="_blank" style="text-decoration:none;color:${C.ink};">${html}</a>` : html);
  const word = `<div style="font-family:${FONT_D};font-size:26px;line-height:26px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:${C.ink};">${name}</div>
<div style="padding-top:4px;${td(`font-size:11px;line-height:13px;font-weight:600;letter-spacing:2.5px;text-transform:uppercase;color:${C.ink3};`)}">Wear the vibe</div>`;
  return `<tr><td class="sv-px" bgcolor="${C.card}" style="background-color:${C.card};padding:14px 32px 12px;border-bottom:1px solid ${C.line};border-radius:8px 8px 0 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
${logo ? `<td width="80" valign="middle" style="padding:0 12px 0 0;">${wrap(logo)}</td>` : ''}
<td valign="middle">${wrap(word)}</td>
${ref ? `<td class="sv-hide" align="right" valign="middle" style="${td(`font-size:12px;line-height:16px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:${C.ink3};white-space:nowrap;`)}">Order<br><span style="color:${C.ink};font-weight:700;">${esc(ref)}</span></td>` : ''}
</tr></table>
</td></tr>`;
}

function footer(store, reason) {
  const name = esc(store.name);
  const site = safeUrl(store.siteUrl);
  const e = esc(store.supportEmail);
  const link = 'color:#FFFFFF;text-decoration:underline;';
  return `<tr><td class="sv-px" bgcolor="${C.black}" style="background-color:${C.black};padding:26px 32px 28px;border-radius:0 0 8px 8px;">
<p style="margin:0 0 10px;font-family:${FONT_D};font-size:20px;line-height:22px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#FFFFFF;">${name}</p>
<p style="margin:0 0 14px;${td('font-size:14px;line-height:22px;color:#FFFFFF;')}"><a href="mailto:${e}" style="${link}">${e}</a>${site ? ` &nbsp;&middot;&nbsp; <a href="${esc(site)}" target="_blank" style="${link}">${esc(siteLabel(site))}</a>` : ''}</p>
<p style="margin:0;${td(`font-size:12px;line-height:18px;color:${C.onBlack2};`)}">${reason ? esc(reason) : `You are receiving this email because of an order placed at ${name}.`}<br>${COMPANY_LINE}</p>
</td></tr>`;
}

function layout({ store, preheader, body, ref, reason }) {
  const name = esc(store.name);
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no">
<title>${name}</title>
<style>
@media only screen and (max-width:620px){
  .sv-px{padding-left:20px!important;padding-right:20px!important;}
  .sv-h1{font-size:30px!important;line-height:32px!important;}
  .sv-hide{display:none!important;}
  .sv-btn{width:100%!important;}
  .sv-btn a{display:block!important;}
}
</style>
</head>
<body style="margin:0;padding:0;background-color:${C.bg};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;color:${C.bg};font-size:1px;line-height:1px;">${esc(preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}" style="background-color:${C.bg};">
<tr><td align="center" style="padding:24px 10px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${C.card};border-radius:8px;">
${header(store, ref)}
<tr><td class="sv-px" bgcolor="${C.card}" style="background-color:${C.card};padding:30px 32px 34px;">${body}</td></tr>
${footer(store, reason)}
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ---------- text building blocks ----------
function textItems(order) {
  return order.items.map((it) => {
    const qty = Number(it.quantity) || 1;
    const meta = [it.color && `Color: ${it.color}`, it.size && `Size: ${it.size}`, `Qty: ${qty}`].filter(Boolean).join(', ');
    return `- ${it.name} (${meta})  ${money(it.price, order.currency)}${qty > 1 ? ' each' : ''}`;
  }).join('\n');
}

function textTotals(order) {
  const cur = order.currency;
  const l = [];
  if (hasNum(order.subtotal)) l.push(`Subtotal: ${money(order.subtotal, cur)}`);
  if (Number(order.discount) > 0) l.push(`Discount${order.couponCode ? ` (${order.couponCode})` : ''}: -${money(order.discount, cur)}`);
  if (hasNum(order.shippingCost)) l.push(`Shipping: ${Number(order.shippingCost) === 0 ? 'Free' : money(order.shippingCost, cur)}`);
  if (hasNum(order.total)) l.push(`Total: ${money(order.total, cur)}`);
  return l.join('\n');
}

function textProgress(step) {
  return 'Progress: ' + STEPS.map((s, i) => (i === step ? `[${s}]` : s)).join(' > ');
}

function textFooter(store, reason) {
  const site = safeUrl(store.siteUrl);
  return [
    `Need a hand? Reply to this email or write to ${store.supportEmail}.`,
    '',
    `${store.name}${site ? ' | ' + site : ''}`,
    reason || `You are receiving this email because of an order placed at ${store.name}.`,
    COMPANY_TEXT,
  ].join('\n');
}

// ---------- per-type content ----------
// Each returns { subject, preheader, eyebrow, title, paras: [html], textParas: [string],
//                box?: { html, text }, button?, note?, showOrder, showAddress }
function content(type, { store, order, custom }) {
  const ref = orderRef(order);
  const refSp = ref ? ` ${ref}` : '';
  const hi = hello(order);
  const placed = dateStr(order.createdAt);
  const tracking = order.trackingNumber ? String(order.trackingNumber) : '';
  const carrier = order.trackingCarrier ? String(order.trackingCarrier) : '';
  const trackUrl = safeUrl(order.trackingUrl);
  const receipt = safeUrl(order.receiptUrl);
  const site = safeUrl(store.siteUrl);

  switch (type) {
    case 'confirmation': {
      const line = `Thanks for your order${placed ? ` on ${placed}` : ''}. It is confirmed and in our queue, and we will email you again the moment it ships.`;
      return {
        subject: `Order${refSp} confirmed`,
        preheader: `We got your order${refSp}. Here is everything you picked.`,
        eyebrow: 'Order confirmed',
        title: 'We got your order',
        paras: [esc(hi), esc(line)],
        textParas: [hi, line],
        button: receipt ? { label: 'View receipt', url: receipt } : null,
        showOrder: true, showAddress: true,
      };
    }
    case 'processing': {
      const line = 'Your order is in production right now. Next stop is shipping, and you will get the tracking details by email as soon as it leaves us.';
      return {
        subject: `Your order${refSp} is in production`,
        preheader: 'We are getting your order ready. Tracking comes next.',
        eyebrow: 'In production',
        title: 'We are getting it ready',
        paras: [esc(hi), esc(line)],
        textParas: [hi, line],
        showOrder: true, showAddress: true,
      };
    }
    case 'shipped': {
      const line = 'Good news, your order is on its way.' + (trackUrl ? ' Use the button below to follow it.' : '');
      const boxRows = [];
      const boxText = [];
      if (carrier) { boxRows.push(kv('Carrier', esc(carrier))); boxText.push(`Carrier: ${carrier}`); }
      if (tracking) { boxRows.push(kv('Tracking number', esc(tracking))); boxText.push(`Tracking number: ${tracking}`); }
      return {
        subject: `Your order${refSp} is on its way`,
        preheader: tracking ? `Tracking number ${tracking}` : 'Your order has shipped.',
        eyebrow: 'Shipped',
        title: 'Your order is on its way',
        paras: [esc(hi), esc(line)],
        textParas: [hi, 'Good news, your order is on its way.'],
        box: boxRows.length ? { html: boxRows.join(''), text: boxText.join('\n') } : null,
        button: trackUrl ? { label: 'Track your package', url: trackUrl } : null,
        note: trackUrl ? 'Tracking can take up to a day to update after the label is created.' : '',
        showOrder: true, showAddress: true,
      };
    }
    case 'delivered': {
      const line = 'Our carrier marked your order as delivered. We hope you love it. If anything is not right, tell us and we will sort it out.';
      return {
        subject: `Your order${refSp} was delivered`,
        preheader: 'Your order has arrived. Enjoy the vibe.',
        eyebrow: 'Delivered',
        title: 'It has landed',
        paras: [esc(hi), esc(line)],
        textParas: [hi, line],
        button: site ? { label: 'Visit the store', url: site } : null,
        showOrder: true, showAddress: false,
      };
    }
    case 'cancelled': {
      const l1 = `Your order${refSp} has been cancelled. If you were charged, the payment goes back to your original payment method.`;
      const l2 = 'Did not ask for this, or want to order again? Reply to this email and we will help.';
      return {
        subject: `Your order${refSp} was cancelled`,
        preheader: `Order${refSp} has been cancelled.`,
        eyebrow: 'Cancelled',
        title: 'Your order was cancelled',
        paras: [esc(hi), esc(l1), esc(l2)],
        textParas: [hi, l1, l2],
        button: site ? { label: 'Visit the store', url: site } : null,
        showOrder: true, showAddress: false,
      };
    }
    case 'refunded': {
      const l1 = `We have issued a refund for your order${refSp} to your original payment method.`;
      const l2 = 'Depending on your bank or card issuer, it usually shows up on your statement within 5 to 10 business days.';
      const boxRows = [];
      const boxText = [];
      if (ref) { boxRows.push(kv('Order', esc(ref))); boxText.push(`Order: ${ref}`); }
      boxRows.push(kv('Refunded to', 'Original payment method'));
      boxText.push('Refunded to: original payment method');
      return {
        subject: `Your refund${refSp ? ` for order${refSp}` : ''} is on its way`,
        preheader: 'Your refund has been issued.',
        eyebrow: 'Refund issued',
        title: 'Your refund is on its way',
        paras: [esc(hi), esc(l1), esc(l2)],
        textParas: [hi, l1, l2],
        box: { html: boxRows.join(''), text: boxText.join('\n') },
        button: receipt ? { label: 'View receipt', url: receipt } : null,
        showOrder: true, showAddress: false,
      };
    }
    case 'custom': {
      const body = String(custom.bodyText ?? '').replace(/\r\n?/g, '\n').trim();
      const blocks = body ? body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean) : [];
      return {
        subject: String(custom.subject || '').trim() || `A message from ${store.name}`,
        preheader: (blocks[0] || '').replace(/\s+/g, ' ').slice(0, 100),
        eyebrow: ref ? `About order ${ref}` : 'A note from us',
        title: '',
        paras: blocks.map((b) => esc(b).replace(/\n/g, '<br>')),
        textParas: blocks,
        showOrder: false, showAddress: false,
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
  const step = STEP_OF[type];

  let body = '';
  if (c.eyebrow) body += eyebrow(c.eyebrow);
  if (c.title) body += h1(c.title);
  if (step !== undefined) body += progress(step);
  body += c.paras.map((x, i) => p(x, i === 0 && c.title ? `color:${C.ink};font-weight:600;` : '')).join('');
  if (c.box && c.box.html) body += infoBox(c.box.html);
  if (c.button) body += button(c.button.label, c.button.url);
  if (c.note) body += `<p style="margin:8px 0 0;${td(`font-size:13px;line-height:19px;color:${C.ink3};`)}">${esc(c.note)}</p>`;
  if (c.showOrder) body += orderSummary(order);
  if (c.showAddress) body += addressBlock(order);
  body += helpBlock(store);

  const html = layout({ store, preheader: c.preheader, body, ref: orderRef(order) });

  const t = [];
  t.push(store.name.toUpperCase());
  t.push((c.title || c.eyebrow).toUpperCase());
  if (step !== undefined) t.push(textProgress(step));
  t.push(...c.textParas);
  if (c.box && c.box.text) t.push(c.box.text);
  if (c.button && safeUrl(c.button.url)) t.push(`${c.button.label}: ${c.button.url}`);
  if (c.showOrder && (order.items.length || hasNum(order.total))) {
    const placed = dateStr(order.createdAt);
    t.push(`ORDER${orderRef(order) ? ' ' + orderRef(order) : ''}${placed ? ` (${placed})` : ''}\n${order.items.length ? textItems(order) + '\n\n' : ''}${textTotals(order)}`);
  }
  if (c.showAddress) {
    const lines = addressLines(order.shippingAddress);
    if (lines.length) t.push(`SHIPPING TO\n${lines.join('\n')}`);
  }
  t.push(textFooter(store));

  return { subject: c.subject, html, text: t.join('\n\n') + '\n' };
}

// ---------- cart recovery (Analiză, contract ANALIZA.md section 2) ----------
// Sent only by a person from the CRM, never automatically. No prices: the cart came from the
// browser, so the email only names the products and links back to them.
// ctx = { store, firstName, stage: 'checkout_email'|'begin_checkout'|'payment_failed',
//         items: [{ name, variant, image, url }], shopUrl, freeShippingOver }
function recoveryItems(items) {
  const rows = items.map((it) => {
    const u = safeUrl(it.url);
    const name = u ? `<a href="${esc(u)}" target="_blank" style="color:${C.ink};text-decoration:none;">${esc(it.name)}</a>` : esc(it.name);
    return `<tr>
<td width="72" valign="top" style="padding:16px 14px 16px 0;border-bottom:1px solid ${C.line};">${u ? `<a href="${esc(u)}" target="_blank" style="text-decoration:none;">${itemImage(it)}</a>` : itemImage(it)}</td>
<td valign="top" style="padding:16px 0;border-bottom:1px solid ${C.line};">
<div style="${td(`font-size:16px;line-height:21px;font-weight:700;color:${C.ink};`)}">${name}</div>
${it.variant ? `<div style="padding-top:5px;${td(`font-size:13px;line-height:19px;color:${C.ink2};`)}">${esc(it.variant)}</div>` : ''}
${u ? `<div style="padding-top:6px;${td('font-size:13px;line-height:18px;')}"><a href="${esc(u)}" target="_blank" style="color:${C.accT};font-weight:700;text-decoration:underline;">View product</a></div>` : ''}
</td>
</tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:30px 0 0;"><tr><td>
${sectionTitle('Your picks')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0;">${rows}</table>
</td></tr></table>`;
}

export function renderRecoveryEmail(ctx) {
  const c = ctx || {};
  const store = normalize({ store: c.store }).store;
  const items = (Array.isArray(c.items) ? c.items : []).filter((it) => it && it.name).slice(0, 10);
  const first = String(c.firstName || '').trim().split(/\s+/)[0] || '';
  const hi = first ? `Hi ${first},` : 'Hi there,';
  const failed = c.stage === 'payment_failed';
  const l1 = failed
    ? 'Your payment did not go through, so your order was not completed. It happens, often because of a bank check.'
    : 'You were almost done. The items you picked are still waiting for you.';
  const l2 = failed
    ? 'If you still want it, you can place the order again in a minute. Just reply to this email if something went wrong and we will help.'
    : 'Pick up where you left off whenever you are ready. If you had a question about sizing or shipping, just reply to this email.';
  const ship = Number(c.freeShippingOver) > 0 ? `Free shipping on orders over ${money(c.freeShippingOver, 'USD').replace(/\.00$/, '')}.` : '';
  const target = safeUrl(items[0]?.url) || safeUrl(c.shopUrl) || safeUrl(store.siteUrl);
  const label = failed ? 'Try again' : 'Back to your picks';
  const subject = failed ? 'Your order did not go through' : 'You left something in your cart';
  const preheader = failed ? 'Your payment did not go through. Your picks are still here.' : 'Your picks are still here when you are ready.';
  const eyebrowText = failed ? 'Order not completed' : 'Still thinking?';
  const title = failed ? 'Your order did not go through' : 'You left something behind';
  const reason = `You are receiving this email because you started an order at ${store.name}.`;

  let body = eyebrow(eyebrowText) + h1(title);
  body += p(esc(hi), `color:${C.ink};font-weight:600;`) + p(esc(l1)) + p(esc(l2));
  if (ship) body += p(esc(ship));
  body += button(label, target);
  if (items.length) body += recoveryItems(items);
  body += helpBlock(store);
  const html = layout({ store, preheader, body, ref: '', reason });

  const t = [store.name.toUpperCase(), title.toUpperCase(), hi, l1, l2];
  if (ship) t.push(ship);
  if (target) t.push(`${label}: ${target}`);
  if (items.length) t.push('YOUR PICKS\n' + items.map((it) => `- ${it.name}${it.variant ? ` (${it.variant})` : ''}${safeUrl(it.url) ? `: ${it.url}` : ''}`).join('\n'));
  t.push(textFooter(store, reason));
  return { subject, html, text: t.join('\n\n') + '\n' };
}

export const EMAIL_TYPES = TYPES;
export default renderEmail;
