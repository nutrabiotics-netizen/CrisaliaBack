// Lista explícita: no enviar identificadores, nombres, contactos ni el formulario completo.
const CAMPOS = new Set([
  'motivoConsulta', 'motivoPrincipal', 'motivoAtencion', 'enfermedadActual', 'eaTiempoEvolucion', 'eaSintomas',
  'eaInicio', 'eaFormaAparicion', 'eaEvolucion', 'eaSintomasAsociados', 'eaFactoresDesencadenantes',
  'eaFactoresMejoranEmpeoran', 'eaTratamientosRealizados', 'eaMedicamentosUtilizados',
  'eaExamenesPrevios', 'eaResultadosRelevantes', 'eaConsultasAnteriores', 'eaEstadoActual',
  'antecedentes', 'antecedentesPatologicos', 'antecedentesFarmacologicos', 'antecedentesQuirurgicos',
  'antecedentesAlergicos', 'antecedentesFamiliares', 'revisionSistemas', 'signosVitales',
  'anpAlimentacion', 'anpActividadFisica', 'anpExposiciones', 'anpExposicionPsicosocial',
  'anpInmunizaciones', 'anpHabitos', 'anpVivienda',
  'examenMedico', 'diagnosticos', 'analisisyplan', 'edad', 'sex'
]);

export function camposClinicos(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => CAMPOS.has(key)));
}

export function contextoClinico(
  modalidad: string, motivo: string | undefined, prellenado: unknown,
  preconsulta: { analisisIA?: string; historiaClinica?: unknown; alertaMedica?: unknown; objetivos?: string[] } | null,
  borrador: unknown
): Record<string, unknown> {
  const result = {
    modalidad, motivoConsulta: motivo,
    preconsulta: preconsulta ? {
      analisis: preconsulta.analisisIA, historiaClinica: preconsulta.historiaClinica,
      alertaMedica: preconsulta.alertaMedica, objetivos: preconsulta.objetivos
    } : null,
    consulta: { ...camposClinicos(prellenado), ...camposClinicos(borrador) }
  };
  if (JSON.stringify(result).length > 40000) throw new Error('El contexto clínico supera el límite de 40.000 caracteres.');
  return result;
}
