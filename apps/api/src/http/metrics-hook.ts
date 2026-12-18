import type { FastifyInstance } from 'fastify';
import type { Metrics } from '../metrics';

/** Mide la latencia de cada ruta y deja una advertencia si es lenta o termina en 5xx. */
export function registerMetricsHook(app: FastifyInstance, metrics: Metrics): void {
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    metrics.observe(`http ${req.method} ${route}`, reply.elapsedTime);
    if (reply.elapsedTime > 250 || reply.statusCode >= 500) {
      req.log.warn({ route, status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, 'request lenta o con error');
    }
  });
}
