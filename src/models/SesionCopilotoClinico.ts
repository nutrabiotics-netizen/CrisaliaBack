import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  citaId: { type: Schema.Types.ObjectId, required: true, unique: true },
  medicoId: { type: Schema.Types.ObjectId, required: true },
  sessionId: { type: String, required: true, index: true },
  bpoSessionId: String,
  meetingId: String,
  attendeeId: String,
  activa: { type: Boolean, default: true },
  leaseUntil: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true });

export default mongoose.model('SesionCopilotoClinico', schema);
