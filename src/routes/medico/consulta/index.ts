import { Router } from 'express';
import { authenticate, authorize } from '../../../middleware/auth';
import { UserRole } from '../../../types';
import { obtenerConsulta, iniciarConsulta } from '../../../controllers/medico/consulta/consultaController';
import { prellenadoHCConsulta } from '../../../controllers/medico/consulta/prellenadoHCController';

const router = Router();

router.get('/:citaId', authenticate, authorize(UserRole.MEDICO), obtenerConsulta);
router.put('/:citaId/iniciar', authenticate, authorize(UserRole.MEDICO), iniciarConsulta);
router.post('/:citaId/prellenado-ia', authenticate, authorize(UserRole.MEDICO), prellenadoHCConsulta);
router.get('/:citaId/prellenado-ia', authenticate, authorize(UserRole.MEDICO), prellenadoHCConsulta);

export default router;
