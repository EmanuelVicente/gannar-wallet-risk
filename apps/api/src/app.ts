import cors from '@fastify/cors';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type { AppConfig } from './config';
import type { Db } from './db';
import { registerErrorHandler } from './http/error-handler';
import { registerMetricsHook } from './http/metrics-hook';
import { Metrics } from './metrics';
import { BackOffice } from './modules/backoffice/backoffice';
import { backOfficeRoutes } from './modules/backoffice/routes';
import { eventsRoutes } from './modules/events/routes';
import { healthRoutes } from './modules/health/routes';
import { PlayersRepository } from './modules/players/players';
import { playersRoutes } from './modules/players/routes';
import type { RulesStore } from './modules/risk/rules-store';
import { riskRoutes } from './modules/risk/routes';
import { SimulatorService } from './modules/simulator/service';
import { simulatorRoutes } from './modules/simulator/routes';
import { WalletService } from './modules/wallet/service';
import { walletRoutes } from './modules/wallet/routes';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  rules: RulesStore;
}

/** Composición: crea los servicios, configura Fastify y registra las rutas de cada módulo. */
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
  const players = new PlayersRepository(db);
  const bo = new BackOffice(db, config.exposureShards);
  const sim = new SimulatorService(db, config.simTargetUrl, app.log);

  await app.register(cors, { origin: true });
  registerMetricsHook(app, metrics);
  registerErrorHandler(app);

  // Las mismas rutas se exponen en la raíz y bajo /api: en AWS el balanceador reparte /api/* a la API
  // y el resto a la web, sin reescribir rutas.
  const routes = async (r: FastifyInstance) => {
    await r.register(healthRoutes({ db, rules, metrics, commit: config.gitSha }));
    await r.register(walletRoutes({ wallet }));
    await r.register(playersRoutes({ players, defaultPlayerBalance: config.defaultPlayerBalance }));
    await r.register(eventsRoutes);
    await r.register(backOfficeRoutes({ bo, players, rules, defaultPlayerBalance: config.defaultPlayerBalance }));
    await r.register(riskRoutes({ rules }));
    await r.register(simulatorRoutes({ sim }));
  };
  await app.register(routes);
  await app.register(routes, { prefix: '/api' });

  return { app, metrics };
}
