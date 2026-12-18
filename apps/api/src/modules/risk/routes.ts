import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { PageQuery, parse } from '../../http/validate';
import type { RulesStore } from './rules-store';

/** Consulta y edición de las reglas de riesgo en caliente (back office). */
export const riskRoutes =
  ({ rules }: { rules: RulesStore }): FastifyPluginAsync =>
  async (r) => {
    r.get('/bo/rules', async () => rules.get());
    r.get('/bo/rules/history', async (req) => rules.history(parse(PageQuery, req.query).limit));
    r.put('/bo/rules', async (req) => {
      const body = parse(
        z.object({
          config: z.unknown(),
          note: z.string().max(500).optional(),
          expectedVersion: z.number().int().optional(),
        }),
        req.body,
      );
      const operator = String(req.headers['x-operator'] ?? 'operador').slice(0, 64);
      const snap = await rules.update(body.config, operator, body.note ?? null, body.expectedVersion);
      req.log.info({ evt: 'rules_updated', version: snap.version, operator }, 'reglas actualizadas');
      return snap;
    });
  };
