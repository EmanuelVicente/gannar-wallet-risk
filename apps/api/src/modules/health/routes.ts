import type { FastifyPluginAsync } from 'fastify';
import type { Db } from '../../db';
import type { Metrics } from '../../metrics';
import type { RulesStore } from '../risk/rules-store';

export interface HealthDeps {
  db: Db;
  rules: RulesStore;
  metrics: Metrics;
  /** Commit desplegado: permite comprobar con un curl qué código corre en cada entorno. */
  commit: string;
}

export const healthRoutes =
  ({ db, rules, metrics, commit }: HealthDeps): FastifyPluginAsync =>
  async (r) => {
    r.get('/health/live', async () => ({ status: 'ok', commit }));
    r.get('/health', async (_req, reply) => {
      try {
        await db.query('SELECT 1');
        return { status: 'ok', commit, rulesVersion: rules.get().version };
      } catch {
        return reply.status(503).send({ status: 'db_unavailable' });
      }
    });
    r.get('/metrics', async () => ({ ...metrics.snapshot(), rulesVersion: rules.get().version }));
  };
