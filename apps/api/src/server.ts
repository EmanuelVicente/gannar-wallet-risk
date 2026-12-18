import { buildApp } from './app';
import { loadConfig } from './config';
import { createPool } from './db';
import { runMigrations } from './migrate';
import { RulesStore } from './risk/rules-store';

async function main() {
  const config = loadConfig();
  const db = createPool(config.databaseUrl, config.poolMax);

  if (config.runMigrations) {
    const applied = await runMigrations(db, config.migrationsDir);
    if (applied.length) console.log(JSON.stringify({ level: 'info', msg: 'migraciones aplicadas', applied }));
  }

  const rules = new RulesStore(db, config.databaseUrl, config.exposureShards, config.rulesPollMs, {
    info: (o, m) => console.log(JSON.stringify({ level: 'info', msg: m, ...o })),
    warn: (o, m) => console.warn(JSON.stringify({ level: 'warn', msg: m, ...o })),
    error: (o, m) => console.error(JSON.stringify({ level: 'error', msg: m, ...o })),
  });
  await rules.init();

  const { app } = await buildApp({ config, db, rules });
  await app.listen({ port: config.port, host: config.host });

  // Apagado ordenado: deja de aceptar conexiones, termina lo que está en curso y cierra el pool.
  // Si el proceso muere antes (kill -9, caída del host) no se pierde nada: cada transacción
  // confirma todo o nada y el proveedor reintenta de forma idempotente.
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'apagando');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await app.close();
      await rules.close();
      await db.end();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
