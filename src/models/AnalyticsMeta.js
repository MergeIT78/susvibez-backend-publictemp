import mongoose from 'mongoose';

// Small key/value state for the analytics jobs (e.g. key 'gsc': last sync time and error).
const analyticsMetaSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { versionKey: false, timestamps: true });

export default mongoose.model('AnalyticsMeta', analyticsMetaSchema);
