import mongoose from 'mongoose';

// Recovery emails sent BY A PERSON from the CRM (never automatic). Used for the 7-day guard
// (per customer email) and for `mailSentAt` / `recovered` in /api/analytics/leads.
const leadMailSchema = new mongoose.Schema({
  leadId: { type: String, required: true },
  email: { type: String, required: true },
  at: { type: Date, default: Date.now },
  status: { type: String, enum: ['sent', 'failed', 'skipped'] },
  outbox: { type: Boolean, default: undefined }, // no transport: written to tmp/outbox (dev)
  redirected: { type: Boolean, default: undefined },
  subject: String,
  error: { type: String, default: '' },
  by: { type: String, default: '' },
}, { versionKey: false });

leadMailSchema.index({ email: 1, at: -1 });

export default mongoose.model('LeadMail', leadMailSchema);
