import type {
  BackOfficeSummaryDto,
  BetExplainDto,
  DecisionDto,
  ExposureDto,
  PlayerListDto,
  RejectionReason,
  RiskLevel,
  RiskSignal,
  Selection,
} from '@gannar/shared';
import type { Db } from '../../db';
import { iso, isoOrNull } from '../../iso';
import { mapPlayer, type PlayerDbRow } from '../players/players';

/** Columnas de `bets` que se leen para listar decisiones. */
interface DecisionDbRow {
  reserve_id: string;
  player_id: string;
  decision: 'ACCEPTED' | 'REJECTED';
  state: string;
  risk_level: RiskLevel;
  risk_score: number;
  stake: string;
  potential_payout: string;
  selections: Selection[];
  signals: RiskSignal[];
  reasons: RejectionReason[];
  rules_version: number;
  timings: Record<string, number>;
  created_at: Date;
}

/** Fila completa de `bets` (`SELECT *`), para explicar una apuesta. */
interface BetDbRow extends DecisionDbRow {
  exposure_shard: number | null;
  exposure_amount: string;
  settle_result: string | null;
  settle_payout: string | null;
  debited_at: Date | null;
  settled_at: Date | null;
  cancelled_at: Date | null;
}

interface LedgerDbRow {
  type: string;
  balance_delta: string;
  reserved_delta: string;
  created_at: Date;
}

/**
 * Consultas de solo lectura para el back office: no escribe nada. Las altas de jugadores viven en
 * `PlayersRepository` y todo movimiento de dinero en `WalletService`.
 */
export class BackOffice {
  constructor(
    private readonly db: Db,
    private readonly shards: number,
  ) {}

  async summary(): Promise<Omit<BackOfficeSummaryDto, 'rulesVersion'>> {
    const [players, byLevel, lastMinute, recentReasons] = await Promise.all([
      this.db.query<{
        players: number;
        requests_analyzed: string;
        accepted: string;
        rejected: string;
        total_balance: string;
        total_reserved: string;
      }>(
        `SELECT count(*)::int AS players,
                coalesce(sum(requests_analyzed),0)::bigint::text AS requests_analyzed,
                coalesce(sum(accepted_count),0)::bigint::text AS accepted,
                coalesce(sum(rejected_count),0)::bigint::text AS rejected,
                coalesce(sum(balance),0)::text AS total_balance,
                coalesce(sum(reserved),0)::text AS total_reserved
           FROM players`,
      ),
      this.db.query<{ risk_level: RiskLevel; n: number }>(`SELECT risk_level, count(*)::int AS n FROM players GROUP BY risk_level`),
      this.db.query<{ decisions: number; rejected: number }>(
        `SELECT count(*)::int AS decisions,
                count(*) FILTER (WHERE decision = 'REJECTED')::int AS rejected
           FROM bets WHERE created_at > now() - interval '60 seconds'`,
      ),
      this.db.query<{ code: string; n: number }>(
        `SELECT r ->> 'code' AS code, count(*)::int AS n
           FROM (SELECT reasons FROM bets WHERE decision = 'REJECTED' ORDER BY created_at DESC LIMIT 2000) b,
                jsonb_array_elements(b.reasons) r
          GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
      ),
    ]);
    const p = players.rows[0]!;
    const levels: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 0, HIGH: 0, BLOCKED: 0 };
    for (const r of byLevel.rows) levels[r.risk_level] = r.n;
    return {
      players: p.players,
      requestsAnalyzed: Number(p.requests_analyzed),
      accepted: Number(p.accepted),
      rejected: Number(p.rejected),
      totalBalance: p.total_balance,
      totalReserved: p.total_reserved,
      playersByLevel: levels,
      lastMinute: { decisions: lastMinute.rows[0]!.decisions, rejected: lastMinute.rows[0]!.rejected },
      topRejectionReasons: recentReasons.rows,
    };
  }

  async listPlayers(opts: { level?: string; q?: string; limit: number; offset: number }): Promise<PlayerListDto> {
    const where = `($1::text IS NULL OR risk_level = $1) AND ($2::text IS NULL OR id ILIKE '%' || $2 || '%')`;
    const params = [opts.level ?? null, opts.q ?? null];
    const [rows, total] = await Promise.all([
      this.db.query<PlayerDbRow>(
        `SELECT id, currency, balance, reserved, risk_level, risk_score, risk_signals, requests_analyzed,
                accepted_count, rejected_count, settled_count, won_count, updated_at
           FROM players WHERE ${where}
          ORDER BY CASE risk_level WHEN 'BLOCKED' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                   risk_score DESC, updated_at DESC
          LIMIT $3 OFFSET $4`,
        [...params, opts.limit, opts.offset],
      ),
      this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM players WHERE ${where}`, params),
    ]);
    return {
      total: total.rows[0]!.n,
      items: rows.rows.map(mapPlayer),
    };
  }

  async decisions(opts: { playerId?: string; decision?: string; limit: number; before?: string }): Promise<DecisionDto[]> {
    const res = await this.db.query<DecisionDbRow>(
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
  async explainBet(reserveId: string): Promise<BetExplainDto | null> {
    const [bet, ledger, pending] = await Promise.all([
      this.db.query<BetDbRow>(`SELECT * FROM bets WHERE reserve_id = $1`, [reserveId]),
      this.db.query<LedgerDbRow>(
        `SELECT type, balance_delta, reserved_delta, created_at FROM ledger_entries WHERE bet_id = $1 ORDER BY id`,
        [reserveId],
      ),
      this.db.query<{ result: string; payout: string | null }>(
        `SELECT result, payout FROM pending_settlements WHERE reserve_id = $1`,
        [reserveId],
      ),
    ]);
    const row = bet.rows[0];
    if (!row) return null;
    const pend = pending.rows[0];
    return {
      ...mapDecision(row),
      exposureShard: row.exposure_shard,
      exposureAmount: row.exposure_amount,
      settle: row.settle_result ? { result: row.settle_result, payout: row.settle_payout } : null,
      timestamps: {
        created: iso(row.created_at),
        debited: isoOrNull(row.debited_at),
        settled: isoOrNull(row.settled_at),
        cancelled: isoOrNull(row.cancelled_at),
      },
      ledger: ledger.rows.map((l) => ({
        type: l.type,
        balanceDelta: l.balance_delta,
        reservedDelta: l.reserved_delta,
        at: iso(l.created_at),
      })),
      pendingSettlement: pend ? { result: pend.result, payout: pend.payout } : null,
    };
  }

  async exposure(limit: number): Promise<ExposureDto> {
    const res = await this.db.query<{ event_id: string; market: string; liability: string; shards_used: number }>(
      `SELECT event_id, market, sum(liability)::text AS liability, count(*)::int AS shards_used
         FROM exposure GROUP BY event_id, market
        ORDER BY sum(liability) DESC LIMIT $1`,
      [limit],
    );
    return {
      shards: this.shards,
      items: res.rows.map((r) => ({
        eventId: r.event_id,
        market: r.market,
        liability: r.liability,
        shardsUsed: r.shards_used,
      })),
    };
  }
}

function mapDecision(r: DecisionDbRow): DecisionDto {
  return {
    reserveId: r.reserve_id,
    playerId: r.player_id,
    decision: r.decision,
    state: r.state,
    riskLevel: r.risk_level,
    riskScore: r.risk_score,
    stake: r.stake,
    potentialPayout: r.potential_payout,
    selections: r.selections,
    signals: r.signals,
    reasons: r.reasons,
    rulesVersion: r.rules_version,
    timings: r.timings,
    createdAt: iso(r.created_at),
  };
}
