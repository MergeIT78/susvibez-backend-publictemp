// What a CUSTOMER may see of their own order (D1, CRM-fix 14.12). A whitelist on purpose: any field
// added to the Order model later (CRM timeline, email log, claims, notes, Stripe ids) stays
// admin-only until someone decides to list it here. Admin routes return the full document.
import { CARRIER_TRACKING } from './email.js';

export const CUSTOMER_ORDER_FIELDS = [
  '_id', 'orderNumber', 'createdAt', 'updatedAt', 'currency',
  'items', 'subtotal', 'discount', 'shipping', 'total', 'couponCode',
  'shippingAddress', 'paymentStatus', 'fulfillmentStatus',
  'trackingNumber', 'trackingCarrier', 'trackingUrl', 'shippedAt', 'deliveredAt',
  'stripeReceiptUrl',
];

/** Mongoose projection string for populate()/select() of customer-facing orders. */
export const CUSTOMER_ORDER_SELECT = CUSTOMER_ORDER_FIELDS.filter((k) => k !== 'trackingUrl').join(' ');

/** Public tracking link from the server's carrier table ('' when unknown). */
export function trackingUrlFor(carrier, number) {
  // Own keys only: the carrier can be free text typed in the admin ("constructor" is not a carrier).
  const prefix = Object.hasOwn(CARRIER_TRACKING, carrier || '') ? CARRIER_TRACKING[carrier] : '';
  return number && prefix ? prefix + encodeURIComponent(number) : '';
}

/** Plain object with only the customer-facing fields (accepts a document or a lean object). */
export function customerOrderView(order) {
  if (!order) return order;
  const o = typeof order.toJSON === 'function' ? order.toJSON() : order;
  const out = {};
  for (const k of CUSTOMER_ORDER_FIELDS) if (o[k] !== undefined) out[k] = o[k];
  if (out.trackingUrl === undefined) out.trackingUrl = trackingUrlFor(o.trackingCarrier, o.trackingNumber);
  return out;
}
