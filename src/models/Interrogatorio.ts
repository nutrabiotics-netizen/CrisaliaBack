import type { SintesisCaso } from '../services/ai/anamnesisAgentService';
import mongoose, { Schema, Document } from 'mongoose';

export interface IInterrogatorio extends Document {
  pacienteId: mongoose.Types.ObjectId;
  tipo: 'primera_vez' | 'control';
  conexionOrigen?: import('../services/paciente/conexionOrigen').ConexionOrigen;
  estado: 'en_proceso' | 'completado' | 'pendiente';
  progreso: number;
  respuestas: Record<string, any>;
  resumenesFase2?: {
    estado: 'pendiente' | 'procesando' | 'completado' | 'error';
    disponibleEn?: Date; token?: string; intentos: number;
  };
  sugerenciasFase2?: import('../services/ai/sugerenciasTerapeuticas').TrabajoTerapeutico;
  analisisHormonal?: Partial<Record<import('../services/ai/hormonalFlow').FaseHormonal, import('../services/ai/hormonalFlow').TrabajoHormonal>>;
  fuentesHormonal?: Partial<Record<import('../services/ai/hormonalFlow').FaseHormonal, import('../services/ai/hormonalFlow').EntradaHormonal>>;
  fase1?: import('../services/ai/fase1Flow').EstadoFase1;
  fase2?: import('../services/ai/fase2Flow').EstadoFase2;
  fase2Generacion?: number;
  rdaVersion?: number;
  rdaUltimaCorreccion?: { questionId: string; version: number };
  rdaCorreccionPendiente?: { questionId: string; proyeccionAnterior: Record<string, any> };
  fase2Reinicio?: { requestId: string; pendiente: boolean; generacion: number };
  fase2Operacion?: { token: string; requestId: string; venceEn: Date; preparandoExamenes?: boolean; contextoRDA?: string; reiniciando?: boolean };
  observacionesIA?: string[];
  sintesisCaso?: SintesisCaso;
  preguntasSugeridasMedico?: string[];
  analisisIA?: string;
  historiaClinica?: {
    motivoConsulta: { motivoPrincipal: string; tiempoEvolucion?: string; sintomaConsulta?: string };
    enfermedadActual: { tiempoEvolucion?: string; sintomas?: string; inicio: string; formaAparicion: string; evolucion: string; sintomasAsociados: string; factoresDesencadenantes: string; factoresMejoranEmpeoran: string; tratamientosRealizados: string; medicamentosUtilizados: string; examenesPrevios: string; resultadosRelevantes: string; consultasAnteriores: string; estadoActual: string };
    antecedentes: {
      patologicos: string; farmacologicos: string; quirurgicos: string; alergicos: string;
      familiares: string; ginecologicos: string; toxicos?: string;
      alimentacion?: string; actividadFisica?: string; exposiciones?: string;
      exposicionPsicosocial?: string; inmunizaciones?: string;
    };
  };
  alertaMedica?: {
    motivo: string;
    instruccion: string;
    mensajeUrgencias: string;
    banderasRojas: string[];
    registradoEn: Date;
  };
  analisisFisiologicoIA?: any[];
  objetivos?: string[];
  recomendacionAutomatica?: {
    semaforizacion: any[];
    recomendacionesOTC: string[];
    estiloVida: string[];
    estrategiasFuncionales: any[];
    llamadoAccion: string;
    generadoEn: Date;
  };
  perfilRadar?: {
    textoAnalisis: string;
    json: any;
    generadoEn: Date;
    politicaProductos?: { version: number; conexionOrigen: number | null; permitidos: boolean };
  };
  notasMedico?: string;
  notasHistorial?: Array<{ texto: string; creadoEn: Date }>;
  revisadoPorMedico?: mongoose.Types.ObjectId;
  revisadoEn?: Date;
  creadoPor?: mongoose.Types.ObjectId;
  creadoPorRol?: string;
  actualizadoPor?: mongoose.Types.ObjectId;
  actualizadoPorRol?: string;
  createdAt: Date;
  updatedAt: Date;
}

const InterrogatorioSchema = new Schema<IInterrogatorio>(
  {
    pacienteId: {
      type: Schema.Types.ObjectId,
      ref: 'Paciente',
      required: true
    },
    tipo: {
      type: String,
      enum: ['primera_vez', 'control'],
      required: true,
      default: 'primera_vez'
    },
    conexionOrigen: { type: Number, enum: [1, 2, 3], immutable: true },
    estado: {
      type: String,
      enum: ['en_proceso', 'completado', 'pendiente'],
      default: 'pendiente'
    },
    progreso: {
      type: Number,
      default: 0,
      min: 0,
      max: 100
    },
    respuestas: {
      type: Schema.Types.Mixed,
      default: {}
    },
    fase1: { type: Schema.Types.Mixed },
    analisisHormonal: { type: Schema.Types.Mixed },
    // Copia de las respuestas confirmadas para el worker; nunca se incluye en las lecturas normales de la API.
    fuentesHormonal: { type: Schema.Types.Mixed, select: false },
    // Solo se proyecta en el trabajo interno y en las rutas autorizadas del médico.
    resumenesFase2: { type: Schema.Types.Mixed, select: false },
    sugerenciasFase2: { type: Schema.Types.Mixed, select: false },
    fase2: { type: Schema.Types.Mixed },
    fase2Generacion: Number,
    rdaVersion: Number,
    rdaUltimaCorreccion: { type: Schema.Types.Mixed },
    rdaCorreccionPendiente: { type: Schema.Types.Mixed },
    fase2Reinicio: { type: Schema.Types.Mixed },
    fase2Operacion: { type: Schema.Types.Mixed },
    observacionesIA: {
      type: [String],
      default: []
    },
    sintesisCaso: {
      type: new Schema({
        version: { type: Number, enum: [1], required: true },
        titulo: { type: String, required: true, maxlength: 120 },
        resumen: { type: String, required: true, maxlength: 600 },
        etiquetas: [{ _id: false, tipo: String, valor: String }],
        gruposPreguntas: [{ _id: false, titulo: String, descripcion: String, preguntas: [String] }],
      }, { _id: false }),
      default: undefined,
    },
    preguntasSugeridasMedico: {
      type: [String],
      default: []
    },
    analisisIA: {
      type: String
    },
    historiaClinica: {
      type: Schema.Types.Mixed
    },
    alertaMedica: {
      type: Schema.Types.Mixed
    },
    analisisFisiologicoIA: {
      type: Schema.Types.Mixed,
      default: []
    },
    objetivos: {
      type: [String],
      default: []
    },
    recomendacionAutomatica: {
      type: Schema.Types.Mixed
    },
    perfilRadar: {
      type: Schema.Types.Mixed
    },
    notasMedico: {
      type: String
    },
    notasHistorial: [
      {
        texto:    { type: String, required: true },
        creadoEn: { type: Date,   default: Date.now },
      }
    ],
    revisadoPorMedico: { type: Schema.Types.ObjectId, ref: 'Medico', default: null },
    revisadoEn:        { type: Date, default: null },
    creadoPor: {
      type: Schema.Types.ObjectId,
      refPath: 'creadoPorRol'
    },
    creadoPorRol: {
      type: String,
      enum: ['Paciente', 'Medico', 'Administrativo']
    },
    actualizadoPor: {
      type: Schema.Types.ObjectId,
      refPath: 'actualizadoPorRol'
    },
    actualizadoPorRol: {
      type: String,
      enum: ['Paciente', 'Medico', 'Administrativo']
    }
  },
  {
    timestamps: true
  }
);

// Índice compuesto para búsquedas frecuentes
InterrogatorioSchema.index({ pacienteId: 1, tipo: 1 });
InterrogatorioSchema.index({ pacienteId: 1, estado: 1 });
InterrogatorioSchema.index({ 'analisisHormonal.fase1.estado': 1, 'analisisHormonal.fase1.solicitadoEn': 1 });
InterrogatorioSchema.index({ 'analisisHormonal.fase2.estado': 1, 'analisisHormonal.fase2.solicitadoEn': 1 });
InterrogatorioSchema.index({ 'resumenesFase2.disponibleEn': 1 }, { sparse: true });
InterrogatorioSchema.index({ 'sugerenciasFase2.estado': 1, 'sugerenciasFase2.solicitadoEn': 1 }, { sparse: true });
// Las sesiones antiguas quedan fuera; dos pestañas no pueden crear dos fases 1 activas.
InterrogatorioSchema.index({ pacienteId: 1 }, { unique: true, name: 'fase1_activa_por_paciente',
  partialFilterExpression: { 'fase1.version': { $exists: true }, tipo: 'primera_vez', estado: 'en_proceso' } });

export default mongoose.model<IInterrogatorio>('Interrogatorio', InterrogatorioSchema);

