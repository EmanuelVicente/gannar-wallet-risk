import { Simulation, type SimStats } from '@gannar/simulator';
import type { Db } from './db';
import { WalletError } from './wallet/service';

export interface SimParams {
  players: number;
  ratePerSecond: number;
  durationSeconds: number;
}

interface Logger {
  info: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
}

const ACTIVE = `ended_at IS NULL AND heartbeat_at > now() - interval '15 seconds'`;

/** Lanza y controla el simulador desde el back office (el estado vive en Postgres). */
export class SimController {
  constructor(
    private readonly db: Db,
    private readonly targetUrl: string,
    private readonly log: Logger,
  ) {}

  async status() {
    const res = await this.db.query(
      `SELECT id, params, stats, stop_requested, started_at, heartbeat_at, ended_at, error,
              (${ACTIVE}) AS active
         FROM simulator_runs ORDER BY id DESC LIMIT 1`,
    );
    const r = res.rows[0];
    if (!r) return { active: false, run: null };
    return {
      active: r.active as boolean,
      run: {
        id: Number(r.id),
        params: r.params as SimParams,
        stats: r.stats as Partial<SimStats>,
        stopRequested: r.stop_requested as boolean,
        startedAt: new Date(r.started_at).toISOString(),
        endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
        error: r.error as string | null,
      },
    };
  }

  async start(params: SimParams) {
    // Una sola corrida activa a la vez en todo el clúster.
    const ins = await this.db.query<{ id: string }>(
      `INSERT INTO simulator_runs (params)
       SELECT $1::jsonb WHERE NOT EXISTS (SELECT 1 FROM simulator_runs WHERE ${ACTIVE})
       RETURNING id`,
      [JSON.stringify(params)],
    );
    if (!ins.rows[0]) throw new WalletError(409, 'SIMULATOR_BUSY', 'Ya hay una simulación en curso');
    const id = Number(ins.rows[0].id);
    void this.execute(id, params);
    return { id };
  }

  async stop() {
    const r = await this.db.query(`UPDATE simulator_runs SET stop_requested = true WHERE ${ACTIVE}`);
    return { stopped: (r.rowCount ?? 0) > 0 };
  }

  private async execute(id: number, params: SimParams) {
    const sim = new Simulation({
      baseUrl: this.targetUrl,
      players: params.players,
      ratePerSecond: params.ratePerSecond,
      durationSeconds: params.durationSeconds,
      runId: `bo${id}`,
    });
    let error: string | null = null;
    try {
      await sim.run({
        onStats: async (s) => {
          await this.db.query(
            `UPDATE simulator_runs SET stats = $2::jsonb, heartbeat_at = now() WHERE id = $1`,
            [id, JSON.stringify(s)],
          );
        },
        shouldStop: async () => {
          const r = await this.db.query<{ stop_requested: boolean }>(
            'SELECT stop_requested FROM simulator_runs WHERE id = $1',
            [id],
          );
          return r.rows[0]?.stop_requested ?? true;
        },
      });
    } catch (err) {
      error = (err as Error).message;
      this.log.error({ err: error, id }, 'falló la simulación');
    } finally {
      await this.db
        .query(`UPDATE simulator_runs SET ended_at = now(), error = $2, stats = $3::jsonb WHERE id = $1`, [
          id,
          error,
          JSON.stringify(sim.stats),
        ])
        .catch(() => undefined);
    }
  }
}
