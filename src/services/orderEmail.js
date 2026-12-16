import Order from '../models/Order.js';
import Settings from '../models/Settings.js';
import User from '../models/User.js';
import { renderEmail } from './emailRender.js';
import { deliverEmail, hasTransport } from './mailer.js';
import { trackingUrlFor } from './orderView.js';

// Every customer email of an order goes through this module:
//   build ctx (forma.md A) -> renderEmail(type, ctx) -> deliverEmail (forma.md C) -> emailLog entry.
// Automatic emails are sent at most once via an atomic claim on a `...SentAt` field
// (findOneAndUpdate on `field: null`). The claim stays only when the mail really went ('sent');
// it is released on 'failed' and on 'skipped' (no address / no transport), so a later trigger can
// still send it (D5, CRM-fix 14.12). See sendStatusEmailOnce for why that can't double-send.

export const EMAIL_TYPES = ['confirmation', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded', 'custom'];

export const CLAIM_FIELD = {
  confirmation: 'confirmationSentAt',
  processing: 'processingEmailSentAt',
  shipped: 'shippingEmailSentAt',
  delivered: 'deliveredEmailSentAt',
  cancelled: 'cancelledEmailSentAt',
  refunded: 'refundedEmailSentAt',
};

export const SETTING_FIELD = {
  processing: 'emailOnProcessing',
  shipped: 'emailOnShipped',
  delivered: 'emailOnDelivered',
  cancelled: 'emailOnCancelled',
  refunded: 'emailOnRefunded',
};

const EMAIL_LOG_MAX = 200; // keep the order document bounded

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

/** Customer address of an order: shipping email, then guest email, then the linked account. */
export async function recipientOf(order) {
  const direct = clean(order.shippingAddress?.email) || clean(order.guestEmail);
  if (direct) return direct.toLowerCase();
  const u = order.user;
  if (u && typeof u === 'object' && u.email) return clean(u.email).toLowerCase();
  if (u) {
    const user = await User.findById(u).select('email').lean();
    if (user?.email) return clean(user.email).toLowerCase();
  }
  return '';
}

/** Is the automatic email for this transition switched on in Settings? (missing field = on) */
export async function isAutoEmailEnabled(type) {
  const field = SETTING_FIELD[type];
  if (!field) return true;
  const s = await Settings.findOne({ key: 'store' }).select(field).lean();
  return s?.[field] !== false;
}

async function storeInfo() {
  const s = await Settings.findOne({ key: 'store' }).select('storeName storeUrl').lean();
  // Contact address in customer emails: SUPPORT_EMAIL or support@susvibez.com (not storeEmail from Settings).
  const apiBase = clean(process.env.PUBLIC_API_URL).replace(/\/+$/, '');
  return {
    name: s?.storeName || 'SusVibez',
    supportEmail: clean(process.env.SUPPORT_EMAIL) || 'support@susvibez.com',
    siteUrl: s?.storeUrl || 'https://susvibez.com',
    // EMAIL_LOGO_URL wins; otherwise the logo served by this backend from public/email/.
    logoUrl: clean(process.env.EMAIL_LOGO_URL) || (apiBase ? `${apiBase}/email/logo-480.png` : ''),
  };
}

export function absoluteImage(src) {
  const s = clean(src);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const base = clean(process.env.PUBLIC_API_URL).replace(/\/+$/, '');
  return base && s.startsWith('/') ? base + s : '';
}

function trackingUrlOf(order) {
  return trackingUrlFor(order.trackingCarrier, order.trackingNumber);
}

/** ctx exactly as forma.md A (amounts passed through as stored, never recalculated). */
export async function buildEmailContext(order, { custom, receiptUrl } = {}) {
  const a = order.shippingAddress || {};
  return {
    order: {
      orderNumber: order.orderNumber,
      createdAt: order.createdAt,
      currency: order.currency || 'USD',
      items: (order.items || []).map((i) => ({
        name: i.name || '',
        color: i.color || '',
        size: i.size || '',
        quantity: i.quantity,
        price: i.price,
        image: absoluteImage(i.image),
      })),
      subtotal: order.subtotal,
      shippingCost: order.shipping,
      discount: order.discount,
      couponCode: order.couponCode || '',
      total: order.total,
      shippingAddress: {
        name: [a.firstName, a.lastName].filter(Boolean).join(' '),
        line1: a.address || '',
        line2: '',
        city: a.city || '',
        state: a.state || '',
        postalCode: a.zip || '',
        country: a.country || '',
        email: a.email || order.guestEmail || '',
      },
      trackingNumber: order.trackingNumber || '',
      trackingCarrier: order.trackingCarrier || '',
      trackingUrl: trackingUrlOf(order),
      receiptUrl: receiptUrl || order.stripeReceiptUrl || '',
    },
    store: await storeInfo(),
    ...(custom ? { custom: { subject: String(custom.subject || ''), bodyText: String(custom.bodyText || '') } } : {}),
  };
}

export async function renderOrderEmail(order, type, opts = {}) {
  if (!EMAIL_TYPES.includes(type)) throw new Error(`Unknown email type: ${type}`);
  return renderEmail(type, await buildEmailContext(order, opts));
}

/**
 * Render + deliver one email for an order and append it to order.emailLog.
 * Never throws: failures end up as an emailLog entry with status 'failed'.
 */
export async function sendOrderEmail(order, type, { by = 'system', custom, receiptUrl } = {}) {
  const to = await recipientOf(order);
  let entry;
  try {
    const { subject, html, text } = await renderOrderEmail(order, type, { custom, receiptUrl });
    const r = await deliverEmail({ to, subject, html, text, type, orderNumber: order.orderNumber });
    entry = { at: new Date(), type, to, subject: r.subject, status: r.status, error: r.error || '', by };
    if (r.redirected) entry.redirected = true;
  } catch (err) {
    entry = { at: new Date(), type, to, subject: '', status: 'failed', error: String(err.message || err).slice(0, 300), by };
  }
  await Order.updateOne(
    { _id: order._id },
    { $push: { emailLog: { $each: [entry], $slice: -EMAIL_LOG_MAX } } }
  ).catch((err) => console.error('emailLog write failed:', err.message));
  if (entry.status === 'failed') console.error(`Email ${type} for ${order.orderNumber} failed: ${entry.error}`);
  return entry;
}

/** Log an automatic email that was deliberately NOT sent (e.g. notify:false). Nothing is rendered or delivered. */
export async function logSkippedEmail(order, type, by, reason) {
  const entry = { at: new Date(), type, to: await recipientOf(order), subject: '', status: 'skipped', error: reason, by };
  await Order.updateOne(
    { _id: order._id },
    { $push: { emailLog: { $each: [entry], $slice: -EMAIL_LOG_MAX } } }
  ).catch((err) => console.error('emailLog write failed:', err.message));
  return entry;
}

/**
 * Automatic status email, AT MOST ONCE per order and type.
 * @returns the emailLog entry, or null when disabled in Settings / already sent by another path.
 */
export async function sendStatusEmailOnce(orderId, type, { by = 'system', checkSettings = true, receiptUrl } = {}) {
  const field = CLAIM_FIELD[type];
  if (!field) throw new Error(`No automatic email for type: ${type}`);
  if (checkSettings && !(await isAutoEmailEnabled(type))) return null;

  const order = await Order.findOneAndUpdate(
    { _id: orderId, [field]: null },
    { $set: { [field]: new Date() } },
    { new: true }
  ).lean();
  if (!order) return null; // already claimed by another path (or order gone)
  const release = () => Order.updateOne({ _id: orderId }, { $set: { [field]: null } }).catch(() => {});

  // Still undeliverable for the same reason as the last attempt of this type (no address, or no
  // EMAIL_USER): don't write a second outbox file / log line on every webhook retry or status
  // cycle. Release and report the earlier entry; once the reason is gone the next trigger sends.
  const to = await recipientOf(order);
  if (!to || !hasTransport()) {
    const reason = !to ? 'no recipient address' : 'EMAIL_USER not set: written to tmp/outbox';
    const last = [...(order.emailLog || [])].reverse().find((e) => e.type === type && !/notify:false/.test(e.error || ''));
    if (last && last.status === 'skipped' && last.error === reason && (last.to || '') === to) {
      await release();
      return last;
    }
  }

  const entry = await sendOrderEmail(order, type, { by, receiptUrl });
  if (entry.status !== 'sent') {
    // Nothing reached the customer ('failed' or 'skipped'): free the claim so a later retry
    // (webhook retry, next transition, admin action) can still send it. No double mail is possible:
    // the claim is kept as soon as one send succeeds, and only the holder of the claim sends.
    await release();
  }
  return entry;
}

/**
 * Send the order-confirmation email AT MOST ONCE per order (order creation OR the Stripe
 * webhook, including retries). Same contract as before: true only if this call sent it.
 */
export async function sendConfirmationOnce(orderId, { receiptUrl } = {}) {
  const entry = await sendStatusEmailOnce(orderId, 'confirmation', { checkSettings: false, receiptUrl });
  return entry?.status === 'sent';
}

/** Automatic email that belongs to a fulfillment transition (none for 'unfulfilled'). */
export function emailTypeForFulfillment(status) {
  return ['processing', 'shipped', 'delivered', 'cancelled'].includes(status) ? status : null;
}
