import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { RISK_LEVELS, isMoneyString } from '@gannar/shared';
import { AppError } from '../../errors';
import { CurrencySchema, PageQuery, parse } from '../../http/validate';
import type { PlayersRepository } from '../players/players';
import type { RulesStore } from '../risk/rules-store';
import type { BackOffice } from './backoffice';

export interface BackOfficeRoutesDeps {
  bo: BackOffice;
  players: PlayersRepository;
  rules: RulesStore;
  defaultPlayerBalance: string;
}

const DecisionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  decision: z.enum(['ACCEPTED', 'REJECTED']).optional(),
  before: z.string().datetime().optional(),
});

export const backOfficeRoutes =
  ({ bo, players, rules, defaultPlayerBalance }: BackOfficeRoutesDeps): FastifyPluginAsync =>
  async (r) => {
    r.get('/bo/summary', async () => ({ ...(await bo.summary()), rulesVersion: rules.get().version }));

    r.get('/bo/players', async (req) => {
      const q = parse(PageQuery.extend({ level: z.enum(RISK_LEVELS).optional(), q: z.string().max(64).optional() }), req.query);
      return bo.listPlayers(q);
    });

    r.get<{ Params: { id: string } }>('/bo/players/:id', async (req) => {
      const p = await players.get(req.params.id);
      if (!p) throw new AppError(404, 'PLAYER_NOT_FOUND', `No existe el jugador ${req.params.id}`);
      return p;
    });

    r.get<{ Params: { id: string } }>('/bo/players/:id/decisions', async (req) =>
      bo.decisions({ playerId: req.params.id, ...parse(DecisionsQuery, req.query) }),
    );

    r.get('/bo/decisions', async (req) => bo.decisions(parse(DecisionsQuery, req.query)));

    r.get<{ Params: { reserveId: string } }>('/bo/bets/:reserveId', async (req) => {
      const b = await bo.explainBet(req.params.reserveId);
      if (!b) throw new AppError(404, 'BET_NOT_FOUND', `No existe la apuesta ${req.params.reserveId}`);
      return b;
    });

    r.get('/bo/exposure', async (req) => bo.exposure(parse(PageQuery, req.query).limit));

    r.post('/bo/players', async (req) => {
      const body = parse(
        z.object({
          id: z.string().min(1).max(64),
          currency: CurrencySchema.default('USD'),
          balance: z.string().refine(isMoneyString, 'Monto inválido').default(defaultPlayerBalance),
        }),
        req.body,
      );
      return { id: body.id, ...(await players.ensure(body.id, body.currency, body.balance)) };
    });
  };
