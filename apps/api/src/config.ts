import path from 'node:path';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} debe ser un entero`);
  return n;
}

export interface AppConfig {
  databaseUrl: string;
  port: number;
  host: string;
  poolMax: number;
  /** Cantidad de filas de exposición por (evento, mercado). No cambiar con datos existentes. */
  exposureShards: number;
  /** Saldo simulado con el que se crea un jugador desconocido al recibir su primera apuesta. */
  defaultPlayerBalance: string;
  runMigrations: boolean;
  migrationsDir: string;
  logLevel: string;
  /** Fracción de decisiones aceptadas que se loguean (los rechazos siempre). */
  logAcceptedSample: number;
  /** Cada cuánto se verifica la versión de reglas (respaldo por si se pierde una notificación). */
  rulesPollMs: number;
  /** URL contra la que el simulador (lanzado desde el back office) envía su tráfico. */
  simTargetUrl: string;
  /** Commit de git del que salió este despliegue (lo fija el CDK). Se expone en /health. */
  gitSha: string;
}

/**
 * En AWS el host, usuario y clave llegan por separado (la clave desde Secrets Manager), así que no
 * existe una URL ya armada. Se codifican los caracteres especiales de la clave.
 */
function urlFromParts(env: NodeJS.ProcessEnv): string | undefined {
  const { DB_HOST, DB_USER, DB_PASSWORD, DB_NAME } = env;
  if (!DB_HOST || !DB_USER || !DB_PASSWORD || !DB_NAME) return undefined;
  const port = env.DB_PORT ?? '5432';
  return `postgres://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}@${DB_HOST}:${port}/${DB_NAME}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL ?? urlFromParts(env);
  if (!databaseUrl) throw new Error('Falta DATABASE_URL (o DB_HOST, DB_USER, DB_PASSWORD y DB_NAME)');
  return {
    databaseUrl,
    port: int('PORT', 4000),
    host: env.HOST ?? '0.0.0.0',
    poolMax: int('DB_POOL_MAX', 20),
    exposureShards: int('EXPOSURE_SHARDS', 8),
    defaultPlayerBalance: env.DEFAULT_PLAYER_BALANCE ?? '1000.00',
    runMigrations: (env.RUN_MIGRATIONS ?? 'false') === 'true',
    migrationsDir: env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), '../../db/migrations'),
    logLevel: env.LOG_LEVEL ?? 'info',
    logAcceptedSample: Math.min(1, Math.max(0, Number(env.LOG_ACCEPTED_SAMPLE ?? 1))),
    rulesPollMs: int('RULES_POLL_MS', 5000),
    simTargetUrl: env.SIM_TARGET_URL ?? `http://127.0.0.1:${int('PORT', 4000)}`,
    gitSha: env.GIT_SHA || 'dev',
  };
}
