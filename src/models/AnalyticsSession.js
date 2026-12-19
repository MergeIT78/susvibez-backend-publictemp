import mongoose from 'mongoose';

// One visit (contract ANALIZA.md section 1). Source, landing page, device and country are fixed
// from the first event of the session. `anon` = visitor without consent (no sid/vid): only the
// visit is counted. Sessions expire 400 days after their last activity, like the events.
const cartLineSchema = new mongoose.Schema({
  id: String, slug: String, name: String, variant: String, price: Number, qty: Number,
}, { _id: false });

const analyticsSessionSchema = new mongoose.Schema({
  sid: { type: String, default: null },
  vid: { type: String, default: null },
  anon: { type: Boolean, default: false },
  start: { type: Date, required: true },
  last: { type: Date, required: true },
  source: String,
  medium: String,
  campaign: String,
  landing: String,
  device: String,
  country: { type: String, default: null },
  steps: {
    view_item: Boolean,
    add_to_cart: Boolean,
    begin_checkout: Boolean,
    checkout_email: Boolean,
    purchase: Boolean,
  },
  email: { type: String, default: undefined },
  emailAt: { type: Date, default: undefined },
  cart: { type: [cartLineSchema], default: undefined },
  value: { type: Number, default: undefined },
  orderNumber: { type: String, default: undefined },
  mailSentAt: { type: Date, default: undefined }, // recovery email sent from the CRM (by a person)
}, { versionKey: false });

analyticsSessionSchema.index({ sid: 1 }, { unique: true, partialFilterExpression: { sid: { $type: 'string' } } });
analyticsSessionSchema.index({ start: -1 });
analyticsSessionSchema.index({ email: 1 }, { sparse: true });
analyticsSessionSchema.index({ orderNumber: 1 }, { sparse: true });
analyticsSessionSchema.index({ last: 1 }, { expireAfterSeconds: 400 * 86400 });

export default mongoose.model('AnalyticsSession', analyticsSessionSchema);
