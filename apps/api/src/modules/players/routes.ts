import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../errors';
import { CurrencySchema, parse } from '../../http/validate';
import { toBalanceDto, type PlayersRepository } from './players';

export interface PlayersRoutesDeps {
  players: PlayersRepository;
  defaultPlayerBalance: string;
}

const IdSchema = z.string().min(1).max(64);

export const playersRoutes =
  ({ players, defaultPlayerBalance }: PlayersRoutesDeps): FastifyPluginAsync =>
  async (r) => {
    /** Saldo del jugador. Solo lectura: 404 si todavía no existe. */
    r.get<{ Params: { id: string } }>('/players/:id', async (req) => {
      const id = parse(IdSchema, req.params.id);
      const p = await players.get(id);
      if (!p) throw new AppError(404, 'PLAYER_NOT_FOUND', `No existe el jugador ${id}`);
      return toBalanceDto(p);
    });

    /** Alta idempotente: crea al jugador con saldo simulado si no existía y devuelve su saldo. */
    r.put<{ Params: { id: string }; Querystring: { currency?: string } }>('/players/:id', async (req) => {
      const id = parse(IdSchema, req.params.id);
      const currency = parse(CurrencySchema.default('USD'), req.query.currency);
      await players.ensure(id, currency, defaultPlayerBalance);
      return toBalanceDto((await players.get(id))!);
    });
  };
