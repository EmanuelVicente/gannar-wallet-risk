import cors from '@fastify/cors';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { z, type ZodType } from 'zod';
import {
  CancelRequestSchema,
  DebitRequestSchema,
  RISK_LEVELS,
  ReserveRequestSchema,
  SettleRequestSchema,
  fromCents,
  isMoneyString,
  toCents,
} from '@gannar/shared';
import { BackOffice } from './backoffice';
import type { AppConfig } from './config';
import type { Db } from './db';
import { FIXTURE_IDS, generateMatch } from './events';
import { Metrics } from './metrics';
import { RuleConflictError, RuleValidationError, type RulesStore } from './risk/rules-store';
import { SimController } from './sim-control';
import { WalletError, WalletService } from './wallet/service';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  rules: RulesStore;
}

function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new WalletError(
      400,
      'INVALID_REQUEST',
      r.error.issues.map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`).join('; '),
    );
  }
  return r.data;
}

const PgTransient = new Set(['57P01', '57P03', '53300', '08006', '08001', '08003', '08004', '57014']);

export async function buildApp({ config, db, rules }: AppDeps): Promise<{ app: FastifyInstance; metrics: Metrics }> {
  const app = Fastify({
    logger: { level: config.logLevel },
    // El servicio loguea una línea por decisión: se evita el log automático por request.
    logController: new LogController({ disableRequestLogging: true }),
    // Por encima del idle timeout del ALB (60 s) para que el balanceador nunca reciba un cierre sorpresivo.
    keepAliveTimeout: 65_000,
    requestTimeout: 15_000,
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });
  const metrics = new Metrics();
  const wallet = new WalletService(
    db,
    rules,
    {
      exposureShards: config.exposureShards,
      defaultPlayerBalance: config.defaultPlayerBalance,
      logAcceptedSample: config.logAcceptedSample,
    },
    metrics,
    app.log,
  );
  const bo = new BackOffice(db, config.exposureShards);
  const sim = new SimController(db, config.simTargetUrl, app.log);

  await app.register(cors, { origin: true });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    metrics.observe(`http ${req.method} ${route}`, reply.elapsedTime);
    if (reply.elapsedTime > 250 || reply.statusCode >= 500) {
      req.log.warn({ route, status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, 'request lenta o con error');
    }
  });

  app.setErrorHandler((err: Error & { code?: string; statusCode?: number }, req, reply) => {
    if (err instanceof WalletError) {
      return reply.status(err.status).send({ error: err.code, message: err.message });
    }
    if (err instanceof RuleValidationError) {
      return reply.status(422).send({ error: 'INVALID_RULES', message: err.message, issues: err.issues });
    }
    if (err instanceof RuleConflictError) {
      return reply.status(409).send({ error: 'RULES_VERSION_CONFLICT', message: err.message, currentVersion: err.currentVersion });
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

  // Las mismas rutas se exponen en la raíz y bajo /api: en AWS el balanceador reparte /api/* a la API
  // y el resto a la web, sin reescribir rutas.
  const routes = async (r: FastifyInstance) => {
    // ------------------------------------------------------------------ salud
    r.get('/health/live', async () => ({ status: 'ok' }));
    r.get('/health', async (_req, reply) => {
      try {
        await db.query('SELECT 1');
        return { status: 'ok', rulesVersion: rules.get().version };
      } catch {
        return reply.status(503).send({ status: 'db_unavailable' });
      }
    });
    r.get('/metrics', async () => ({ ...metrics.snapshot(), rulesVersion: rules.get().version }));

    // ------------------------------------------------- operaciones del proveedor
    r.post('/wallet/reserve', async (req) => wallet.reserve(parse(ReserveRequestSchema, req.body)));
    r.post('/wallet/debit', async (req) => wallet.debit(parse(DebitRequestSchema, req.body).reserveId));
    r.post('/wallet/settle', async (req) => wallet.settle(parse(SettleRequestSchema, req.body)));
    r.post('/wallet/cancel', async (req) => wallet.cancel(parse(CancelRequestSchema, req.body).reserveId));

    // Saldo del jugador (se crea con saldo simulado si no existía).
    r.get<{ Params: { id: string }; Querystring: { currency?: string } }>('/players/:id', async (req) => {
      const id = parse(z.string().min(1).max(64), req.params.id);
      const currency = parse(z.string().regex(/^[A-Z]{3}$/).default('USD'), req.query.currency);
      await bo.upsertPlayer(id, currency, config.defaultPlayerBalance);
      const p = await bo.getPlayer(id);
      return {
        id,
        currency: p!.currency,
        balance: p!.balance,
        reserved: p!.reserved,
        available: fromCents(toCents(p!.balance) - toCents(p!.reserved)),
        riskLevel: p!.riskLevel,
      };
    });

    // Partido y cuotas.
    r.get<{ Querystring: { eventId?: string } }>('/events', async (req) => {
      const eventId = req.query.eventId && FIXTURE_IDS.includes(req.query.eventId) ? req.query.eventId : undefined;
      return generateMatch(eventId);
    });
    r.get('/events/all', async () => FIXTURE_IDS.map((id) => generateMatch(id)));

    // ------------------------------------------------------------ back office
    const Page = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    });

    r.get('/bo/summary', async () => ({ ...(await bo.summary()), rulesVersion: rules.get().version }));

    r.get('/bo/players', async (req) => {
      const q = parse(
        Page.extend({ level: z.enum(RISK_LEVELS).optional(), q: z.string().max(64).optional() }),
        req.query,
      );
      return bo.listPlayers(q);
    });

    r.get<{ Params: { id: string } }>('/bo/players/:id', async (req) => {
      const p = await bo.getPlayer(req.params.id);
      if (!p) throw new WalletError(404, 'PLAYER_NOT_FOUND', `No existe el jugador ${req.params.id}`);
      return p;
    });

    r.get<{ Params: { id: string } }>('/bo/players/:id/decisions', async (req) => {
      const q = parse(
        z.object({
          limit: z.coerce.number().int().min(1).max(200).default(50),
          decision: z.enum(['ACCEPTED', 'REJECTED']).optional(),
          before: z.string().datetime().optional(),
        }),
        req.query,
      );
      return bo.decisions({ playerId: req.params.id, ...q });
    });

    r.get('/bo/decisions', async (req) => {
      const q = parse(
        z.object({
          limit: z.coerce.number().int().min(1).max(200).default(50),
          decision: z.enum(['ACCEPTED', 'REJECTED']).optional(),
          before: z.string().datetime().optional(),
        }),
        req.query,
      );
      return bo.decisions(q);
    });

    r.get<{ Params: { reserveId: string } }>('/bo/bets/:reserveId', async (req) => {
      const b = await bo.explainBet(req.params.reserveId);
      if (!b) throw new WalletError(404, 'BET_NOT_FOUND', `No existe la apuesta ${req.params.reserveId}`);
      return b;
    });

    r.get('/bo/exposure', async (req) => bo.exposure(parse(Page, req.query).limit));

    r.post('/bo/players', async (req) => {
      const body = parse(
        z.object({
          id: z.string().min(1).max(64),
          currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
          balance: z.string().refine(isMoneyString, 'Monto inválido').default(config.defaultPlayerBalance),
        }),
        req.body,
      );
      return { id: body.id, ...(await bo.upsertPlayer(body.id, body.currency, body.balance)) };
    });

    // Simulador de actividad (para probar el servicio sin hacer clic manualmente).
    r.get('/bo/simulator', async () => sim.status());
    r.post('/bo/simulator/start', async (req) => {
      const body = parse(
        z.object({
          players: z.number().int().min(5).max(500).default(60),
          ratePerSecond: z.number().min(1).max(150).default(25),
          durationSeconds: z.number().int().min(5).max(900).default(90),
        }),
        req.body ?? {},
      );
      return sim.start(body);
    });
    r.post('/bo/simulator/stop', async () => sim.stop());

    r.get('/bo/rules', async () => rules.get());
    r.get('/bo/rules/history', async (req) => rules.history(parse(Page, req.query).limit));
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
  await app.register(routes);
  await app.register(routes, { prefix: '/api' });

  return { app, metrics };
}
