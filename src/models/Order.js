import mongoose from 'mongoose';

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
  shippingEmailSentAt: { type: Date, default: null } // set when the AWB email actually went out
}, { timestamps: true });

// The admin list, the customer's history and every analytics aggregation sort or match on these.
// Without them each one is a full collection scan — and /stats/analytics fires ~17 at once.
orderSchema.index({ createdAt: -1 });                      // admin list
orderSchema.index({ paymentStatus: 1, createdAt: -1 });    // every revenue/KPI aggregation
orderSchema.index({ user: 1, createdAt: -1 });             // GET /orders/my
orderSchema.index({ fulfillmentStatus: 1 });               // status filter + pending badge

orderSchema.pre('save', function (next) {
  if (!this.orderNumber) {
    this.orderNumber = 'SV-' + Date.now().toString(36).toUpperCase();
  }
  next();
});

export default mongoose.model('Order', orderSchema);
