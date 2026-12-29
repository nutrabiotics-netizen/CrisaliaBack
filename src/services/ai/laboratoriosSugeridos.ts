import Cups2026 from '../../models/Cups2026';
import type { ResultadoRecomendaciones } from './recomendacionStream';

export async function enriquecerLaboratorios(result: ResultadoRecomendaciones): Promise<ResultadoRecomendaciones> {
  // Enriquecer laboratorios con código CUPS desde la BD
  const laboratoriosEnriquecidos = await Promise.all(
    (result.laboratorios || []).map(async (lab: any) => {
      if (lab.codigoCups) return lab;
      if (!lab.nombre) return lab;
      try {
        const palabras = lab.nombre.replace(/[^\w\sáéíóúñ]/gi, '').trim()
          .split(/\s+/).filter((w: string) => w.length > 3).slice(0, 3);
        if (!palabras.length) return lab;
        const regex = new RegExp(palabras.join('.*'), 'i');
        const cups = await Cups2026.findOne({ nombre: { $regex: regex } }).lean();
        if (cups) return { ...lab, codigoCups: (cups as any).codigo, nombre: (cups as any).nombre };
      } catch { /* ignorar */ }
      return lab;
    })
  );
  return { ...result, laboratorios: laboratoriosEnriquecidos };
}
