/** Contrato mínimo de log que usan los servicios (compatible con pino / `app.log`). */
export interface Logger {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
}

/**
 * Logger JSON por consola para lo que se crea antes que la app de Fastify (p. ej. las reglas,
 * que `buildApp` recibe ya construidas). Mantiene el mismo formato de una línea JSON por evento.
 */
export const consoleLogger: Logger = {
  info: (o, m) => console.log(JSON.stringify({ level: 'info', msg: m, ...o })),
  warn: (o, m) => console.warn(JSON.stringify({ level: 'warn', msg: m, ...o })),
  error: (o, m) => console.error(JSON.stringify({ level: 'error', msg: m, ...o })),
};

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
