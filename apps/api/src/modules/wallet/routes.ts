import type { FastifyPluginAsync } from 'fastify';
import { CancelRequestSchema, DebitRequestSchema, ReserveRequestSchema, SettleRequestSchema } from '@gannar/shared';
import { parse } from '../../http/validate';
import type { WalletService } from './service';

/** Operaciones del proveedor: reserve → debit → settle / cancel. */
export const walletRoutes =
  ({ wallet }: { wallet: WalletService }): FastifyPluginAsync =>
  async (r) => {
    r.post('/wallet/reserve', async (req) => wallet.reserve(parse(ReserveRequestSchema, req.body)));
    r.post('/wallet/debit', async (req) => wallet.debit(parse(DebitRequestSchema, req.body).reserveId));
    r.post('/wallet/settle', async (req) => wallet.settle(parse(SettleRequestSchema, req.body)));
    r.post('/wallet/cancel', async (req) => wallet.cancel(parse(CancelRequestSchema, req.body).reserveId));
  };
