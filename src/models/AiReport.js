import mongoose from 'mongoose';

// Daily AI analysis (contract ANALIZA.md section 4). `cost` is an ESTIMATE in USD
// (usage x price table), not an invoice. Only the latest 90 reports are kept.
const aiReportSchema = new mongoose.Schema({
  date: { type: Date, default: Date.now },
  status: { type: String, enum: ['running', 'ok', 'error'], default: 'running' },
  trigger: { type: String, enum: ['daily', 'boot', 'manual'], default: 'daily' },
  by: { type: String, default: 'system' },
  model: String,
  usage: { type: mongoose.Schema.Types.Mixed, default: undefined },
  cost: { type: Number, default: null },
  data: { type: mongoose.Schema.Types.Mixed, default: null },
  error: { type: String, default: null },
  finishedAt: { type: Date, default: null },
}, { versionKey: false });

aiReportSchema.index({ date: -1 });

export default mongoose.model('AiReport', aiReportSchema);
