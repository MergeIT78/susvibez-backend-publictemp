import mongoose from 'mongoose';
import { trackingUrlFor } from '../services/orderView.js';

const orderItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  name: String,
  image: String,
  color: String,
  size: String,
  price: Number,
  currency: String,
  quantity: { type: Number, default: 1 }
}, { _id: false });

// CRM timeline: one entry per status change (payment or fulfillment). `by` = admin email or 'system'.
const statusHistorySchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  field: { type: String, enum: ['payment', 'fulfillment'] },
  from: String,
  to: String,
  by: { type: String, default: 'system' },
}, { _id: false });

// Every customer email we attempted for this order (automatic or manual).
const emailLogSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  type: String,                                   // confirmation|processing|shipped|delivered|cancelled|refunded|custom
  to: String,                                     // the real customer address (even when redirected in dev)
  subject: String,                                // the subject actually used, incl. the "[TEST → ...]" prefix when redirected
  redirected: { type: Boolean, default: undefined }, // true = EMAIL_REDIRECT_TO was on: it went to the test inbox, not to `to`
  status: { type: String, enum: ['sent', 'failed', 'skipped'] },
  error: { type: String, default: '' },
  by: { type: String, default: 'system' },
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderNumber: { type: String, unique: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  guestEmail: { type: String, default: '' },
  items: [orderItemSchema],
  subtotal: Number,
  discount: { type: Number, default: 0 },
  shipping: { type: Number, default: 0 },
  total: Number,
  currency: { type: String, default: 'USD' },
  couponCode: { type: String, default: '' },
  shippingAddress: {
    firstName: String,
    lastName: String,
    email: String,
    phone: String,
    address: String,
    city: String,
    state: String,
    zip: String,
    country: String
  },
  paymentStatus: {
    type: String,
    enum: ['pending', 'paid', 'failed', 'refunded'],
    default: 'pending'
  },
  fulfillmentStatus: {
    type: String,
    enum: ['unfulfilled', 'processing', 'shipped', 'delivered', 'cancelled'],
    default: 'unfulfilled'
  },
  stripePaymentIntentId: { type: String, default: '', index: true }, // looked up on every Stripe webhook
  stripeReceiptUrl: { type: String, default: '' },
  notes: { type: String, default: '' },
  trackingNumber: { type: String, default: '' },
  trackingCarrier: { type: String, default: '' },
  adminNotes: { type: String, default: '' },
  shippedAt: { type: Date, default: null },
  confirmationSentAt: { type: Date, default: null }, // guards against duplicate confirmation emails
  shippingEmailSentAt: { type: Date, default: null }, // set when the AWB email actually went out

  // CRM: when each status was first reached. Orders older than these fields simply have them
  // null; reporting falls back to createdAt (orders are only created after a verified payment).
  paidAt: { type: Date, default: null },
  processingAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  refundedAt: { type: Date, default: null },

  // Atomic "send at most once" claims for the automatic status emails (same pattern as
  // confirmationSentAt; the shipped email reuses shippingEmailSentAt).
  processingEmailSentAt: { type: Date, default: null },
  deliveredEmailSentAt: { type: Date, default: null },
  cancelledEmailSentAt: { type: Date, default: null },
  refundedEmailSentAt: { type: Date, default: null },

  statusHistory: { type: [statusHistorySchema], default: undefined },
  emailLog: { type: [emailLogSchema], default: undefined },
}, { timestamps: true, toJSON: { virtuals: true, id: false } });

// Public tracking link from the server's carrier table (forma.md F.6), so the admin UI and the
// customer view don't keep their own copy of the table. Not stored.
orderSchema.virtual('trackingUrl').get(function () {
  return trackingUrlFor(this.trackingCarrier, this.trackingNumber);
});

// The admin list, the customer's history and every analytics aggregation sort or match on these.
// Without them each one is a full collection scan — and /stats/analytics fires ~17 at once.
orderSchema.index({ createdAt: -1 });                      // admin list
orderSchema.index({ paymentStatus: 1, createdAt: -1 });    // every revenue/KPI aggregation
orderSchema.index({ user: 1, createdAt: -1 });             // GET /orders/my
orderSchema.index({ fulfillmentStatus: 1 });               // status filter + pending badge
orderSchema.index({ 'shippingAddress.email': 1 });         // CRM customer profile lookup
orderSchema.index({ guestEmail: 1 });                      // CRM customer profile lookup (fallback email)

orderSchema.pre('save', function (next) {
  if (!this.orderNumber) {
    this.orderNumber = 'SV-' + Date.now().toString(36).toUpperCase();
  }
  // Stamp the first status dates on creation (POST /orders creates paid orders directly in
  // 'processing'). Only fills empty fields, never changes money or statuses.
  if (this.isNew) {
    const now = new Date();
    if (this.paymentStatus === 'paid' && !this.paidAt) this.paidAt = now;
    if (this.fulfillmentStatus === 'processing' && !this.processingAt) this.processingAt = now;
  }
  next();
});

export default mongoose.model('Order', orderSchema);
