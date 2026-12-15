import { Router, json, type ErrorRequestHandler } from 'express';
import { authenticate, authorize } from '../../../middleware/auth';
import { UserRole } from '../../../types';
import { agregarParaclinicosOcr } from '../../../controllers/paciente/interrogatorio/interrogatorioController';

const router = Router();

const errorLectura: ErrorRequestHandler = (error, _req, res, next) => {
  if (error.type === 'entity.too.large') {
    res.status(413).json({
      success: false,
      message: 'Los resultados extraídos de los exámenes superan el límite de 2 MB. Selecciona menos archivos y vuelve a confirmar.',
    });
  } else if (error.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'No pudimos leer los resultados de los exámenes. Vuelve a confirmar.' });
  } else {
    next(error);
  }
};

router.post('/:interrogatorioId/paraclinicos-ocr', authenticate, authorize(UserRole.PACIENTE),
  json({ limit: '2mb' }), errorLectura, agregarParaclinicosOcr);

export default router;
