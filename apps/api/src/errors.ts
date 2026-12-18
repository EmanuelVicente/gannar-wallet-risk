/**
 * Error de dominio con su traducción HTTP. El manejador global (http/error-handler.ts) lo convierte
 * en `{ error: code, message, ...extra }` con el estado indicado, así que cualquier módulo puede
 * lanzarlo sin conocer Fastify.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Campos adicionales que se incluyen en el cuerpo de la respuesta. */
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}
