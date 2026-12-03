import { Router } from 'express';
import { authenticate, authorize } from '../../../middleware/auth';
import { UserRole } from '../../../types';
import { iniciarCopilotoClinico, cerrarCopilotoClinico, mantenerCopilotoClinico } from '../../../controllers/medico/copiloto-voz/copilotoClinicoController';
import { finalizarConResumen, listarResumenes, guardarResumen } from '../../../controllers/medico/copiloto-voz/resumenCopilotoController';
import {
  getCopilotoVozConfig,
  getCopilotoVozHealth,
  putCopilotoVozConfig,
  sugerirExamenSeccion
} from '../../../controllers/medico/copiloto-voz/copilotoVozController';

const router = Router();
router.post('/sesiones-clinicas', authenticate, authorize(UserRole.MEDICO), iniciarCopilotoClinico);
router.delete('/sesiones-clinicas/:sessionId', authenticate, authorize(UserRole.MEDICO), cerrarCopilotoClinico);
router.post('/sesiones-clinicas/:sessionId/latido', authenticate, authorize(UserRole.MEDICO), mantenerCopilotoClinico);
router.post('/sesiones-clinicas/:sessionId/finalizar', authenticate, authorize(UserRole.MEDICO), finalizarConResumen);
router.get('/resumenes/:citaId', authenticate, authorize(UserRole.MEDICO), listarResumenes);
router.put('/resumenes/:resumenId', authenticate, authorize(UserRole.MEDICO), guardarResumen);

router.get('/health', authenticate, authorize(UserRole.MEDICO), getCopilotoVozHealth);
router.get('/config', authenticate, authorize(UserRole.MEDICO), getCopilotoVozConfig);
router.put('/config', authenticate, authorize(UserRole.MEDICO), putCopilotoVozConfig);

// Sugerencias IA por sección del examen físico guiado
router.post('/sugerir-examen', authenticate, authorize(UserRole.MEDICO), sugerirExamenSeccion);

export default router;
