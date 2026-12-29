// API y servidor WS comparten esta opción. Solo una activación explícita inicia la cola.
export const preliminaresActivas = () =>
  process.env.SUGERENCIAS_PRELIMINARES_FASE2?.trim().toLowerCase() === 'true';
