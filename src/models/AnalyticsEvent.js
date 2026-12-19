import mongoose from 'mongoose';

// One storefront event (contract ANALIZA.md section 1). No IP and no email is ever stored here:
// the checkout email lives only on the session. Events expire after 400 days (TTL on `at`).
const lineSchema = new mongoose.Schema({
  id: String, slug: String, name: String, variant: String, price: Number, qty: Number,
}, { _id: false });

const analyticsEventSchema = new mongoose.Schema({
  t: { type: String, required: true },
  at: { type: Date, required: true },
  sid: { type: String, default: null },
  vid: { type: String, default: null },
  path: String,
  ref: String, // referrer host only (no path, no query)
  utm: { source: String, medium: String, campaign: String, content: String, term: String },
  product: { type: lineSchema, default: undefined },
  items: { type: [lineSchema], default: undefined },
  value: Number,
  orderNumber: String,
  q: String,
  device: String,
  country: String,
}, { versionKey: false });

analyticsEventSchema.index({ at: 1 }, { expireAfterSeconds: 400 * 86400 });
analyticsEventSchema.index({ t: 1, at: -1 });
analyticsEventSchema.index({ 'product.id': 1, t: 1, at: -1 });

export default mongoose.model('AnalyticsEvent', analyticsEventSchema);
