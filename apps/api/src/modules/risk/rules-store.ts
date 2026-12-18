import pg from 'pg';
import { DEFAULT_RISK_CONFIG, RiskConfigSchema, validateAgainstShards, type RiskConfig } from '@gannar/shared';
import { withTx, type Db } from '../../db';
import { AppError } from '../../errors';
import type { Logger } from '../../logger';

const CHANNEL = 'risk_rules_changed';

export interface RulesSnapshot {
  version: number;
  config: RiskConfig;
}

export interface RuleChange {
  version: number;
  changedBy: string;
  note: string | null;
  previous: RiskConfig | null;
  newConfig: RiskConfig;
  changedAt: string;
}

export class RuleConflictError extends AppError {
  constructor(public readonly currentVersion: number) {
    super(409, 'RULES_VERSION_CONFLICT', `Las reglas cambiaron (versión actual ${currentVersion}). Recargá y reintentá.`, { currentVersion });
  }
}

export class RuleValidationError extends AppError {
  constructor(public readonly issues: string[]) {
    super(422, 'INVALID_RULES', issues.join('; '), { issues });
  }
}

/**
 * Las reglas viven en Postgres (fuente de verdad, con historial) y cada instancia de la API las
 * mantiene en memoria, para que decidir una apuesta no cueste una consulta extra.
 *
 * Cómo se enteran del cambio sin desplegar ni reiniciar:
 *   1. LISTEN/NOTIFY: quien edita hace pg_notify dentro de su transacción; llega al COMMIT.
 *   2. Respaldo: cada `pollMs` se compara la versión. Cubre una notificación perdida durante
 *      una reconexión (LISTEN no es durable) y los entornos donde LISTEN no está disponible
 *      (por ejemplo, detrás de un pool en modo transacción).
 */
export class RulesStore {
  private snapshot: RulesSnapshot = { version: 0, config: DEFAULT_RISK_CONFIG };
  private listener: pg.Client | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly db: Db,
    private readonly connectionString: string,
    private readonly shards: number,
    private readonly pollMs: number,
    private readonly log: Logger,
  ) {}

  get(): RulesSnapshot {
    return this.snapshot;
  }

  async init(): Promise<void> {
    await withTx(this.db, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO risk_rules (id, version, config, updated_by) VALUES (1, 1, $1, 'system')
         ON CONFLICT (id) DO NOTHING RETURNING version`,
        [JSON.stringify(DEFAULT_RISK_CONFIG)],
      );
      if (inserted.rowCount) {
        await tx.query(
          `INSERT INTO rule_changes (version, changed_by, note, previous, new_config)
           VALUES (1, 'system', 'Reglas iniciales', NULL, $1)`,
          [JSON.stringify(DEFAULT_RISK_CONFIG)],
        );
      }
    });
    await this.reload();
    this.pollTimer = setInterval(() => void this.poll(), this.pollMs);
    this.pollTimer.unref();
    void this.startListening();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    const l = this.listener;
    this.listener = null;
    if (l) await l.end().catch(() => undefined);
  }

  private async reload(): Promise<void> {
    const res = await this.db.query<{ version: number; config: unknown }>(
      'SELECT version, config FROM risk_rules WHERE id = 1',
    );
    const row = res.rows[0];
    if (!row || row.version === this.snapshot.version) return;
    const parsed = RiskConfigSchema.safeParse(row.config);
    if (!parsed.success) {
      this.log.error({ version: row.version }, 'Las reglas guardadas no son válidas: se conservan las anteriores');
      return;
    }
    this.snapshot = { version: row.version, config: parsed.data };
    this.log.info({ version: row.version }, 'reglas de riesgo actualizadas');
  }

  private async poll(): Promise<void> {
    try {
      await this.reload();
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'no se pudo verificar la versión de reglas');
    }
  }

  private async startListening(): Promise<void> {
    if (this.closed) return;
    const client = new pg.Client({ connectionString: this.connectionString, application_name: 'gannar-rules-listener' });
    const retry = () => {
      if (this.closed) return;
      this.listener = null;
      client.removeAllListeners();
      client.end().catch(() => undefined);
      setTimeout(() => void this.startListening(), 2000).unref();
    };
    client.on('error', (err) => {
      this.log.warn({ err: err.message }, 'listener de reglas caído, reconectando');
      retry();
    });
    client.on('end', retry);
    client.on('notification', (msg) => {
      if (msg.channel === CHANNEL) void this.poll();
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.listener = client;
      // Puede haber cambios entre la caída y la reconexión.
      await this.poll();
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'no se pudo iniciar LISTEN; se usa solo el sondeo');
      retry();
    }
  }

  /** Valida y guarda una nueva versión de reglas con su registro de cambio. */
  async update(
    input: unknown,
    changedBy: string,
    note: string | null,
    expectedVersion?: number,
  ): Promise<RulesSnapshot> {
    const parsed = RiskConfigSchema.safeParse(input);
    if (!parsed.success) {
      throw new RuleValidationError(parsed.error.issues.map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`));
    }
    const shardIssue = validateAgainstShards(parsed.data, this.shards);
    if (shardIssue) throw new RuleValidationError([shardIssue]);

    const next = await withTx(this.db, async (tx) => {
      const cur = await tx.query<{ version: number; config: RiskConfig }>(
        'SELECT version, config FROM risk_rules WHERE id = 1 FOR UPDATE',
      );
      const row = cur.rows[0];
      if (!row) throw new Error('risk_rules sin inicializar');
      if (expectedVersion !== undefined && expectedVersion !== row.version) {
        throw new RuleConflictError(row.version);
      }
      const version = row.version + 1;
      await tx.query(
        'UPDATE risk_rules SET version = $1, config = $2, updated_by = $3, updated_at = now() WHERE id = 1',
        [version, JSON.stringify(parsed.data), changedBy],
      );
      await tx.query(
        `INSERT INTO rule_changes (version, changed_by, note, previous, new_config)
         VALUES ($1, $2, $3, $4, $5)`,
        [version, changedBy, note, JSON.stringify(row.config), JSON.stringify(parsed.data)],
      );
      // Se entrega recién al COMMIT: las demás instancias siempre releen una versión ya visible.
      await tx.query('SELECT pg_notify($1, $2)', [CHANNEL, String(version)]);
      return version;
    });

    // La instancia que edita no espera a la notificación para usar la regla nueva.
    this.snapshot = { version: next, config: parsed.data };
    return this.snapshot;
  }

  async history(limit = 50): Promise<RuleChange[]> {
    const res = await this.db.query(
      `SELECT version, changed_by, note, previous, new_config, changed_at
         FROM rule_changes ORDER BY version DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      version: r.version,
      changedBy: r.changed_by,
      note: r.note,
      previous: r.previous,
      newConfig: r.new_config,
      changedAt: new Date(r.changed_at).toISOString(),
    }));
  }
}
