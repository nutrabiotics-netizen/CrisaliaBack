import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  interrogatorioId: { type: Schema.Types.ObjectId, required: true, unique: true },
  pacienteId: { type: Schema.Types.ObjectId, required: true },
  sessionId: { type: String, required: true, index: true },
  bpoSessionId: String,
  sequence: { type: Number, default: 0 },
  activa: { type: Boolean, default: true },
  leaseUntil: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

export default mongoose.model('SesionInterrogatorioVoz', schema);
