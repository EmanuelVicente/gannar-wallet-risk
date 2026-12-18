import pg from 'pg';

// NUMERIC se devuelve como string (comportamiento por defecto de pg): nunca se convierte a float.
// BIGINT también llega como string; los contadores que mostramos los convertimos explícitamente.

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(connectionString: string, max: number): Db {
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Una consulta colgada no debe retener una conexión (y el bloqueo de una fila) para siempre.
    statement_timeout: 10_000,
    application_name: 'gannar-wallet-api',
  });
  // Un error en una conexión ociosa (por ejemplo, la base se reinició) no debe tumbar el proceso.
  pool.on('error', (err) => {
    console.error(JSON.stringify({ level: 'error', msg: 'pg pool idle client error', err: err.message }));
  });
  return pool;
}

const RETRYABLE = new Set([
  '40P01', // deadlock_detected
  '40001', // serialization_failure
]);

export function isRetryable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && RETRYABLE.has((err as { code?: string }).code ?? '');
}

/**
 * Ejecuta `fn` dentro de una transacción. Si Postgres aborta por deadlock o conflicto de
 * serialización, reintenta toda la transacción (es seguro: aún no se respondió nada y
 * ningún efecto se confirmó). Cualquier otro error hace ROLLBACK y se propaga.
 */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>, maxAttempts = 4): Promise<T> {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const tx = await db.connect();
    try {
      await tx.query('BEGIN');
      const result = await fn(tx);
      await tx.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await tx.query('ROLLBACK');
      } catch {
        // si falla el ROLLBACK, la conexión está rota: se descarta abajo
      }
      if (isRetryable(err) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2 * attempt + Math.random() * 5));
        continue;
      }
      throw err;
    } finally {
      tx.release();
    }
  }
}
