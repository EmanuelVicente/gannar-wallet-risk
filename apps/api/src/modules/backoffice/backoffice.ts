import type { Db } from './db';

/** Consultas de solo lectura para el back office. Nunca escriben dinero. */
export class BackOffice {
  constructor(
    private readonly db: Db,
    private readonly shards: number,
  ) {}

  async summary() {
    const [players, byLevel, lastMinute, recentReasons] = await Promise.all([
      this.db.query(
        `SELECT count(*)::int AS players,
                coalesce(sum(requests_analyzed),0)::bigint::text AS requests_analyzed,
                coalesce(sum(accepted_count),0)::bigint::text AS accepted,
                coalesce(sum(rejected_count),0)::bigint::text AS rejected,
                coalesce(sum(balance),0)::text AS total_balance,
                coalesce(sum(reserved),0)::text AS total_reserved
           FROM players`,
      ),
      this.db.query(`SELECT risk_level, count(*)::int AS n FROM players GROUP BY risk_level`),
      this.db.query(
        `SELECT count(*)::int AS decisions,
                count(*) FILTER (WHERE decision = 'REJECTED')::int AS rejected
           FROM bets WHERE created_at > now() - interval '60 seconds'`,
      ),
      this.db.query(
        `SELECT r ->> 'code' AS code, count(*)::int AS n
           FROM (SELECT reasons FROM bets WHERE decision = 'REJECTED' ORDER BY created_at DESC LIMIT 2000) b,
                jsonb_array_elements(b.reasons) r
          GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
      ),
    ]);
    const p = players.rows[0];
    const levels: Record<string, number> = { LOW: 0, MEDIUM: 0, HIGH: 0, BLOCKED: 0 };
    for (const r of byLevel.rows) levels[r.risk_level] = r.n;
    return {
      players: p.players as number,
      requestsAnalyzed: Number(p.requests_analyzed),
      accepted: Number(p.accepted),
      rejected: Number(p.rejected),
      totalBalance: p.total_balance as string,
      totalReserved: p.total_reserved as string,
      playersByLevel: levels,
      lastMinute: { decisions: lastMinute.rows[0].decisions as number, rejected: lastMinute.rows[0].rejected as number },
      topRejectionReasons: recentReasons.rows as { code: string; n: number }[],
    };
  }

  async listPlayers(opts: { level?: string; q?: string; limit: number; offset: number }) {
    const where = `($1::text IS NULL OR risk_level = $1) AND ($2::text IS NULL OR id ILIKE '%' || $2 || '%')`;
    const params = [opts.level ?? null, opts.q ?? null];
    const [rows, total] = await Promise.all([
      this.db.query(
        `SELECT id, currency, balance, reserved, risk_level, risk_score, risk_signals, requests_analyzed,
                accepted_count, rejected_count, settled_count, won_count, updated_at
           FROM players WHERE ${where}
          ORDER BY CASE risk_level WHEN 'BLOCKED' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                   risk_score DESC, updated_at DESC
          LIMIT $3 OFFSET $4`,
        [...params, opts.limit, opts.offset],
      ),
      this.db.query(`SELECT count(*)::int AS n FROM players WHERE ${where}`, params),
    ]);
    return {
      total: total.rows[0].n as number,
      items: rows.rows.map(mapPlayer),
    };
  }

  async getPlayer(id: string) {
    const res = await this.db.query(`SELECT * FROM players WHERE id = $1`, [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...mapPlayer(row),
      settledStakeSum: row.settled_stake_sum as string,
      settledPaidSum: row.settled_paid_sum as string,
      acceptedStakeSum: row.accepted_stake_sum as string,
      velocity: { window: Number(row.velocity_window), current: row.velocity_cur, previous: row.velocity_prev },
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async decisions(opts: { playerId?: string; decision?: string; limit: number; before?: string }) {
    const res = await this.db.query(
      `SELECT reserve_id, player_id, decision, state, risk_level, risk_score, stake, potential_payout,
              selections, signals, reasons, rules_version, timings, created_at
         FROM bets
        WHERE ($1::text IS NULL OR player_id = $1)
          AND ($2::text IS NULL OR decision = $2)
          AND ($3::timestamptz IS NULL OR created_at < $3)
        ORDER BY created_at DESC LIMIT $4`,
      [opts.playerId ?? null, opts.decision ?? null, opts.before ?? null, opts.limit],
    );
    return res.rows.map(mapDecision);
  }

  /** Todo lo necesario para explicar por qué se aceptó o rechazó una apuesta concreta. */
  async explainBet(reserveId: string) {
    const [bet, ledger, pending] = await Promise.all([
      this.db.query(`SELECT * FROM bets WHERE reserve_id = $1`, [reserveId]),
      this.db.query(
        `SELECT type, balance_delta, reserved_delta, created_at FROM ledger_entries WHERE bet_id = $1 ORDER BY id`,
        [reserveId],
      ),
      this.db.query(`SELECT result, payout, received_at FROM pending_settlements WHERE reserve_id = $1`, [reserveId]),
    ]);
    const row = bet.rows[0];
    if (!row) return null;
    return {
      ...mapDecision(row),
      exposureShard: row.exposure_shard as number | null,
      exposureAmount: row.exposure_amount as string,
      settle: row.settle_result ? { result: row.settle_result as string, payout: row.settle_payout as string | null } : null,
      timestamps: {
        created: iso(row.created_at),
        debited: iso(row.debited_at),
        settled: iso(row.settled_at),
        cancelled: iso(row.cancelled_at),
      },
      ledger: ledger.rows.map((l) => ({
        type: l.type as string,
        balanceDelta: l.balance_delta as string,
        reservedDelta: l.reserved_delta as string,
        at: iso(l.created_at),
      })),
      pendingSettlement: pending.rows[0]
        ? { result: pending.rows[0].result as string, payout: pending.rows[0].payout as string | null }
        : null,
    };
  }

  async exposure(limit: number) {
    const res = await this.db.query(
      `SELECT event_id, market, sum(liability)::text AS liability, count(*)::int AS shards_used
         FROM exposure GROUP BY event_id, market
        ORDER BY sum(liability) DESC LIMIT $1`,
      [limit],
    );
    return {
      shards: this.shards,
      items: res.rows.map((r) => ({
        eventId: r.event_id as string,
        market: r.market as string,
        liability: r.liability as string,
        shardsUsed: r.shards_used as number,
      })),
    };
  }

  async upsertPlayer(id: string, currency: string, balance: string): Promise<{ created: boolean }> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query(
        `WITH ins AS (
           INSERT INTO players (id, currency, balance) VALUES ($1, $2, $3::numeric)
           ON CONFLICT (id) DO NOTHING RETURNING id, balance
         )
         INSERT INTO ledger_entries (player_id, type, balance_delta, reserved_delta)
         SELECT id, 'DEPOSIT', balance, 0 FROM ins RETURNING id`,
        [id, currency, balance],
      );
      await client.query('COMMIT');
      return { created: (ins.rowCount ?? 0) > 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function mapPlayer(r: Record<string, any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    id: r.id as string,
    currency: (r.currency as string).trim(),
    balance: r.balance as string,
    reserved: r.reserved as string,
    riskLevel: r.risk_level as string,
    riskScore: r.risk_score as number,
    signals: r.risk_signals as unknown[],
    requestsAnalyzed: Number(r.requests_analyzed),
    accepted: Number(r.accepted_count),
    rejected: Number(r.rejected_count),
    settled: r.settled_count as number,
    won: r.won_count as number,
    updatedAt: iso(r.updated_at),
  };
}

function mapDecision(r: Record<string, any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    reserveId: r.reserve_id as string,
    playerId: r.player_id as string,
    decision: r.decision as string,
    state: r.state as string,
    riskLevel: r.risk_level as string,
    riskScore: r.risk_score as number,
    stake: r.stake as string,
    potentialPayout: r.potential_payout as string,
    selections: r.selections as unknown[],
    signals: r.signals as unknown[],
    reasons: r.reasons as unknown[],
    rulesVersion: r.rules_version as number,
    timings: r.timings as Record<string, number>,
    createdAt: iso(r.created_at),
  };
}
