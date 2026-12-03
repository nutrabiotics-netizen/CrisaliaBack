import mongoose, { Schema } from 'mongoose';

const contenido = new Schema({
  hallazgosMedico: { type: String, default: '', maxlength: 4000 },
  sugerenciasIA: { type: String, default: '', maxlength: 4000 },
  pendientes: { type: String, default: '', maxlength: 4000 }
}, { _id: false });

const schema = new Schema({
  sessionId: { type: String, required: true, unique: true },
  citaId: { type: Schema.Types.ObjectId, ref: 'Cita', required: true, index: true },
  medicoId: { type: Schema.Types.ObjectId, ref: 'Medico', required: true },
  bpoSessionId: { type: String, required: true, select: false },
  estado: { type: String, enum: ['procesando', 'error', 'borrador', 'guardado'], required: true },
  borrador: { type: contenido, default: undefined },
  contenido: { type: contenido, default: undefined },
  alcanceParcial: { type: Boolean, default: false },
  generadoEn: Date,
  revisadoEn: Date,
  revisadoPor: { type: Schema.Types.ObjectId, ref: 'Medico' },
  version: { type: Number, default: 0 }
}, { timestamps: true });

export default mongoose.model('ResumenCopilotoClinico', schema);
