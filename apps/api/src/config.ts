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
  /** Cada cuánto se verifica la versión de reglas (respaldo por si se pierde una notificación). */
  rulesPollMs: number;
  /** URL contra la que el simulador (lanzado desde el back office) envía su tráfico. */
  simTargetUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Falta DATABASE_URL');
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
    rulesPollMs: int('RULES_POLL_MS', 5000),
    simTargetUrl: env.SIM_TARGET_URL ?? `http://127.0.0.1:${int('PORT', 4000)}`,
  };
}
