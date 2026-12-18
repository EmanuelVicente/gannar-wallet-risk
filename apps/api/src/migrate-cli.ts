import { loadConfig } from './config';
import { createPool } from './db';
import { runMigrations } from './migrate';

const config = loadConfig();
const db = createPool(config.databaseUrl, 2);
runMigrations(db, config.migrationsDir)
  .then((applied) => {
    console.log(applied.length ? `Migraciones aplicadas: ${applied.join(', ')}` : 'Base al día, nada que migrar');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.end());
