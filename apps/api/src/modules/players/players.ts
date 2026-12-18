import {
  fromCents,
  toCents,
  type PlayerBalanceDto,
  type PlayerDetailDto,
  type PlayerRowDto,
  type RiskLevel,
  type RiskSignal,
} from '@gannar/shared';
import type { Db } from '../../db';
import { iso } from '../../iso';

/** Cualquier cosa que ejecute SQL: el pool o una transacción en curso. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

/** Fila de `players` tal como la devuelve pg (bigint llega como string, numeric como string). */
export interface PlayerDbRow {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  risk_level: RiskLevel;
  risk_score: number;
  risk_signals: RiskSignal[];
  requests_analyzed: string;
  accepted_count: string;
  rejected_count: string;
  accepted_stake_sum: string;
  settled_count: number;
  won_count: number;
  settled_stake_sum: string;
  settled_paid_sum: string;
  velocity_window: string;
  velocity_cur: number;
  velocity_prev: number;
  created_at: Date;
  updated_at: Date;
}

/**
 * Crea al jugador con su saldo simulado y el depósito inicial en el libro, en una sola sentencia
 * (atómica). Si ya existía no hace nada. Es la única forma de dar de alta a un jugador: la usan
 * tanto la API de jugadores como el servicio de dinero cuando llega una apuesta de alguien nuevo.
 */
export async function ensurePlayer(exec: Queryable, id: string, currency: string, balance: string): Promise<{ created: boolean }> {
  const res = await exec.query(
    `WITH ins AS (
       INSERT INTO players (id, currency, balance) VALUES ($1, $2, $3::numeric)
       ON CONFLICT (id) DO NOTHING RETURNING id, balance
     )
     INSERT INTO ledger_entries (player_id, type, balance_delta, reserved_delta)
     SELECT id, 'DEPOSIT', balance, 0 FROM ins`,
    [id, currency, balance],
  );
  return { created: (res.rowCount ?? 0) > 0 };
}

export function mapPlayer(r: PlayerDbRow): PlayerRowDto {
  return {
    id: r.id,
    currency: r.currency.trim(),
    balance: r.balance,
    reserved: r.reserved,
    riskLevel: r.risk_level,
    riskScore: r.risk_score,
    signals: r.risk_signals,
    requestsAnalyzed: Number(r.requests_analyzed),
    accepted: Number(r.accepted_count),
    rejected: Number(r.rejected_count),
    settled: r.settled_count,
    won: r.won_count,
    updatedAt: iso(r.updated_at),
  };
}

export function toBalanceDto(p: PlayerRowDto): PlayerBalanceDto {
  return {
    id: p.id,
    currency: p.currency,
    balance: p.balance,
    reserved: p.reserved,
    available: fromCents(toCents(p.balance) - toCents(p.reserved)),
    riskLevel: p.riskLevel,
  };
}

/** Acceso a jugadores (alta y consulta). Las consultas agregadas del back office viven en `BackOffice`. */
export class PlayersRepository {
  constructor(private readonly db: Db) {}

  ensure(id: string, currency: string, balance: string): Promise<{ created: boolean }> {
    return ensurePlayer(this.db, id, currency, balance);
  }

  async get(id: string): Promise<PlayerDetailDto | null> {
    const res = await this.db.query<PlayerDbRow>('SELECT * FROM players WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...mapPlayer(row),
      settledStakeSum: row.settled_stake_sum,
      settledPaidSum: row.settled_paid_sum,
      acceptedStakeSum: row.accepted_stake_sum,
      velocity: { window: Number(row.velocity_window), current: row.velocity_cur, previous: row.velocity_prev },
      createdAt: iso(row.created_at),
    };
  }
}
