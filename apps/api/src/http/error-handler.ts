import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors';

/** Códigos de Postgres que indican un problema transitorio de la base (conexión, recursos, timeout). */
const PgTransient = new Set(['57P01', '57P03', '53300', '08006', '08001', '08003', '08004', '57014']);

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { code?: string; statusCode?: number }, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, ...err.extra });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: 'BAD_REQUEST', message: err.message });
    }
    // Base caída, pool agotado o consulta cancelada: se pide reintentar (el proveedor reenvía y es idempotente).
    const transient =
      (err.code && PgTransient.has(err.code)) ||
      /timeout exceeded when trying to connect|Connection terminated|ECONNREFUSED|ECONNRESET/i.test(err.message);
    req.log.error({ err: err.message, code: err.code, url: req.url }, 'error procesando la solicitud');
    if (transient) {
      return reply.status(503).header('retry-after', '1').send({ error: 'TEMPORARILY_UNAVAILABLE', message: 'Reintentá en un momento' });
    }
    return reply.status(500).send({ error: 'INTERNAL_ERROR', message: 'Error interno' });
  });
}
