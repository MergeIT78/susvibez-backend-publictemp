import Order from '../models/Order.js';

// Status changes with a timeline. Every change of paymentStatus / fulfillmentStatus appends a
// statusHistory entry and stamps the first time a status was reached (paidAt, processingAt, ...).
// The write is conditional on the statuses read just before, so two concurrent changes can't
// both log the same "from" (optimistic retry, 3 attempts).

const FULFILLMENT_STAMP = { processing: 'processingAt', shipped: 'shippedAt', delivered: 'deliveredAt', cancelled: 'cancelledAt' };
const PAYMENT_STAMP = { paid: 'paidAt', refunded: 'refundedAt' };
const HISTORY_MAX = 500;

/**
 * @param orderId
 * @param set     fields to $set; may include fulfillmentStatus / paymentStatus (caller whitelists)
 * @param by      admin email or 'system'
 * @returns { order, before, fulfillmentChanged, paymentChanged } or null if the order does not exist
 */
export async function applyOrderUpdate(orderId, set, by = 'system') {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await Order.findById(orderId)
      .select('fulfillmentStatus paymentStatus paidAt processingAt shippedAt deliveredAt cancelledAt refundedAt')
      .lean();
    if (!before) return null;

    const $set = { ...set };
    const history = [];
    const now = new Date();

    const fulfillmentChanged = set.fulfillmentStatus !== undefined && set.fulfillmentStatus !== before.fulfillmentStatus;
    if (fulfillmentChanged) {
      history.push({ at: now, field: 'fulfillment', from: before.fulfillmentStatus ?? '', to: set.fulfillmentStatus, by });
      const stamp = FULFILLMENT_STAMP[set.fulfillmentStatus];
      if (stamp && !before[stamp] && $set[stamp] === undefined) $set[stamp] = now;
    }
    const paymentChanged = set.paymentStatus !== undefined && set.paymentStatus !== before.paymentStatus;
    if (paymentChanged) {
      history.push({ at: now, field: 'payment', from: before.paymentStatus ?? '', to: set.paymentStatus, by });
      const stamp = PAYMENT_STAMP[set.paymentStatus];
      if (stamp && !before[stamp] && $set[stamp] === undefined) $set[stamp] = now;
    }

    const update = { $set };
    if (history.length) update.$push = { statusHistory: { $each: history, $slice: -HISTORY_MAX } };

    const order = await Order.findOneAndUpdate(
      { _id: orderId, fulfillmentStatus: before.fulfillmentStatus ?? null, paymentStatus: before.paymentStatus ?? null },
      update,
      { new: true, runValidators: true }
    );
    if (order) return { order, before, fulfillmentChanged, paymentChanged };
    // statuses changed between read and write: re-read and try again
  }
  const err = new Error('The order was changed at the same time by someone else. Reload and try again.');
  err.status = 409;
  throw err;
}
