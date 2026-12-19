import mongoose from 'mongoose';

// Google Search Console, one row per (date, kind, key). kind 'total' has key ''.
// `page` on 'query' rows = the page with the most impressions for that query that day.
const gscRowSchema = new mongoose.Schema({
  date: { type: String, required: true }, // YYYY-MM-DD
  kind: { type: String, enum: ['query', 'page', 'total'], required: true },
  key: { type: String, default: '' },
  clicks: { type: Number, default: 0 },
  impressions: { type: Number, default: 0 },
  ctr: { type: Number, default: 0 },
  position: { type: Number, default: 0 },
  page: { type: String, default: undefined },
}, { versionKey: false });

gscRowSchema.index({ date: 1, kind: 1, key: 1 }, { unique: true });
gscRowSchema.index({ kind: 1, date: 1 });

export default mongoose.model('GscRow', gscRowSchema);
