import {
  fromCents,
  toCents,
  type BetState,
  type RejectionReason,
  type ReserveRequest,
  type ReserveResponse,
  type RiskLevel,
  type RiskSignal,
  type Selection,
  type SettleRequest,
  type TransitionResponse,
} from '@gannar/shared';
import { withTx, type Db, type Tx } from '../db';
import type { Metrics } from '../metrics';
import { assess, type PlayerRiskState } from '../risk/engine';
import type { RulesStore } from '../risk/rules-store';

/**
 * Núcleo del dinero. Reglas que no se negocian (cada una con su mecanismo):
 *
 *  - Saldo >= 0 y reservas respaldadas: fila del jugador bloqueada (SELECT ... FOR UPDATE) durante
 *    la decisión + CHECK en la base como última red de seguridad.
 *  - Reintentos sin duplicar: reserveId es la clave natural (PK de bets). Cada transición
 *    cambia de estado bajo bloqueo de la fila de la apuesta, y el libro tiene unicidad
 *    (apuesta, tipo): un segundo cobro o pago es imposible incluso ante un error de lógica.
 *  - Rechazo con saldo intacto: la decisión se toma antes de mover dinero; un rechazo solo
 *    escribe la decisión y los contadores de riesgo.
 *  - Resultados no se pierden: se responde después del COMMIT. Un resultado temprano se guarda
 *    en pending_settlements dentro de la misma transacción.
 *
 * Orden global de bloqueos (evita deadlocks): apuesta -> jugador -> exposición (ordenada).
 */

export class WalletError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class DuplicateBet extends Error {}
class ExposureExceeded extends Error {}

interface PlayerRow {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  accepted_count: string;
  accepted_stake_sum: string;
  settled_count: number;
  won_count: number;
  settled_stake_sum: string;
  settled_paid_sum: string;
  velocity_window: string;
  velocity_cur: number;
  velocity_prev: number;
}

interface BetRow {
  reserve_id: string;
  player_id: string;
  currency: string;
  stake: string;
  potential_payout: string;
  selections: Selection[];
  state: BetState;
  decision: 'ACCEPTED' | 'REJECTED';
  risk_level: RiskLevel;
  signals: RiskSignal[];
  reasons: RejectionReason[];
  exposure_shard: number | null;
  exposure_amount: string;
  settle_result: 'WON' | 'LOST' | null;
  settle_payout: string | null;
}

type BetWithPlayer = BetRow & { balance: string; reserved: string };

interface Logger {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
}

export interface WalletOptions {
  exposureShards: number;
  defaultPlayerBalance: string;
  /** Fracción (0-1) de decisiones ACEPTADAS que se loguean. Los rechazos y las lentas siempre se loguean. */
  logAcceptedSample?: number;
}

const available = (balance: string, reserved: string) => fromCents(toCents(balance) - toCents(reserved));

function shardOf(reserveId: string, shards: number): number {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < reserveId.length; i++) {
    h ^= reserveId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % shards;
}

/** Pares (evento, mercado) únicos y ordenados: mismo orden de bloqueo en todas las transacciones. */
function sortedMarkets(selections: Selection[]): { events: string[]; markets: string[] } {
  const keys = new Map<string, [string, string]>();
  for (const s of selections) keys.set(`${s.eventId}\u0000${s.market}`, [s.eventId, s.market]);
  const sorted = [...keys.values()].sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return { events: sorted.map((k) => k[0]), markets: sorted.map((k) => k[1]) };
}

export class WalletService {
  constructor(
    private readonly db: Db,
    private readonly rules: RulesStore,
    private readonly opts: WalletOptions,
    private readonly metrics: Metrics,
    private readonly log: Logger,
  ) {}

  // ---------------------------------------------------------------- reserve

  async reserve(req: ReserveRequest): Promise<ReserveResponse> {
    const started = performance.now();

    // Camino rápido para reintentos: sin transacción ni bloqueos.
    const existing = await this.findBet(req.reserveId);
    if (existing) {
      this.metrics.inc('reserve.replayed');
      return this.replayReserve(existing, req);
    }

    const stages: Record<string, number> = {};
    let response: ReserveResponse;
    try {
      response = await withTx(this.db, (tx) => this.reserveAttempt(tx, req, stages), { timings: stages });
    } catch (err) {
      if (err instanceof DuplicateBet) {
        // Otro intento de la misma solicitud ganó la carrera: devolvemos su decisión.
        const row = await this.findBet(req.reserveId);
        if (!row) throw err;
        this.metrics.inc('reserve.replayed');
        return this.replayReserve(row, req);
      }
      if (err instanceof ExposureExceeded) {
        // Se deshizo todo (incluidas reservas parciales de exposición). Registramos el rechazo.
        const forced: RejectionReason[] = [{ code: 'EXPOSURE_LIMIT', message: err.message }];
        try {
          response = await withTx(this.db, (tx) => this.reserveAttempt(tx, req, stages, forced), { timings: stages });
        } catch (err2) {
          if (err2 instanceof DuplicateBet) {
            const row = await this.findBet(req.reserveId);
            if (!row) throw err2;
            return this.replayReserve(row, req);
          }
          throw err2;
        }
      } else {
        throw err;
      }
    }

    const totalMs = performance.now() - started;
    stages.totalMs = totalMs;
    for (const [k, v] of Object.entries(stages)) this.metrics.observe(`reserve.${k}`, v);
    this.metrics.inc(`reserve.${response.decision.toLowerCase()}`);
    // A 1000 req/s una línea por decisión son ~1,3 TB de logs al mes. Los rechazos (lo que hay que
    // poder explicar) y las lentas siempre se loguean; las aceptadas se muestrean. Todas las
    // decisiones, con su motivo y tiempos, quedan además guardadas en la tabla bets.
    const sample = this.opts.logAcceptedSample ?? 1;
    const mustLog = response.decision === 'REJECTED' || totalMs > 100 || sample >= 1 || Math.random() < sample;
    if (mustLog) this.log.info(
      {
        evt: 'reserve',
        reserveId: req.reserveId,
        playerId: req.playerId,
        decision: response.decision,
        riskLevel: response.riskLevel, // no usar `level`: choca con el nivel del log de pino
        reasons: response.reasons.map((r) => r.code),
        signals: response.signals.map((s) => s.code),
        stageMs: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      },
      'reserve',
    );
    return response;
  }

  private async reserveAttempt(
    tx: Tx,
    req: ReserveRequest,
    stages: Record<string, number>,
    forced?: RejectionReason[],
  ): Promise<ReserveResponse> {
    const now = () => performance.now();
    let t = now();

    // 1. Bloqueo de la fila del jugador: serializa todas sus solicitudes concurrentes.
    const player = await this.lockPlayer(tx, req.playerId, req.currency);
    stages.lockMs = now() - t;
    t = now();

    // 2. Decisión de riesgo, con el estado ya bloqueado (nadie más puede cambiarlo).
    const snap = this.rules.get();
    const stakeCents = toCents(req.stake);
    const payoutCents = toCents(req.potentialPayout);
    const state: PlayerRiskState = {
      currency: player.currency,
      balanceCents: toCents(player.balance),
      reservedCents: toCents(player.reserved),
      acceptedCount: Number(player.accepted_count),
      acceptedStakeSumCents: toCents(player.accepted_stake_sum),
      settledCount: player.settled_count,
      wonCount: player.won_count,
      settledStakeSumCents: toCents(player.settled_stake_sum),
      settledPaidSumCents: toCents(player.settled_paid_sum),
      velocity: {
        window: Number(player.velocity_window),
        cur: player.velocity_cur,
        prev: player.velocity_prev,
      },
    };
    const a = assess(
      snap.config,
      state,
      { currency: req.currency, stakeCents, payoutCents, selections: req.selections },
      Date.now(),
    );
    const reasons = forced ? [...a.reasons, ...forced] : a.reasons;
    const decision: 'ACCEPTED' | 'REJECTED' = reasons.length === 0 ? 'ACCEPTED' : 'REJECTED';
    stages.riskMs = now() - t;
    t = now();

    // 3. Se registra la apuesta (y su decisión). Si ya existía, es un reintento concurrente.
    const shard = decision === 'ACCEPTED' ? shardOf(req.reserveId, this.opts.exposureShards) : null;
    const exposureCents = decision === 'ACCEPTED' ? payoutCents - stakeCents : 0;
    const inserted = await tx.query(
      `INSERT INTO bets (reserve_id, player_id, currency, stake, potential_payout, selections, state,
                         decision, risk_level, risk_score, signals, reasons, rules_version, timings,
                         exposure_shard, exposure_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (reserve_id) DO NOTHING RETURNING reserve_id`,
      [
        req.reserveId,
        req.playerId,
        req.currency,
        req.stake,
        req.potentialPayout,
        JSON.stringify(req.selections),
        decision === 'ACCEPTED' ? 'RESERVED' : 'REJECTED',
        decision,
        a.level,
        a.score,
        JSON.stringify(a.signals),
        JSON.stringify(reasons),
        snap.version,
        JSON.stringify({ lockMs: round(stages.lockMs ?? 0), riskMs: round(stages.riskMs ?? 0) }),
        shard,
        fromCents(exposureCents),
      ],
    );
    if (!inserted.rowCount) throw new DuplicateBet();
    stages.insertBetMs = now() - t;
    t = now();

    // 4. Exposición de la casa: reclamo atómico por (evento, mercado, shard).
    if (decision === 'ACCEPTED') {
      const { events, markets } = sortedMarkets(req.selections);
      const budgetCents = Math.floor((snap.config.exposureLimitPerMarket * 100) / this.opts.exposureShards);
      const claimed = await tx.query(
        `INSERT INTO exposure (event_id, market, shard, liability)
         SELECT t.e, t.m, $3::smallint, $4::numeric FROM unnest($1::text[], $2::text[]) AS t(e, m)
          WHERE $4::numeric <= $5::numeric
         ON CONFLICT (event_id, market, shard) DO UPDATE
            SET liability = exposure.liability + EXCLUDED.liability
          WHERE exposure.liability + EXCLUDED.liability <= $5::numeric
         RETURNING event_id`,
        [events, markets, shard, fromCents(exposureCents), fromCents(budgetCents)],
      );
      if (claimed.rowCount !== events.length) {
        throw new ExposureExceeded(
          `Exposición de la casa en ${events.length > 1 ? 'alguno de los mercados' : `${events[0]} / ${markets[0]}`} superaría el tope ${snap.config.exposureLimitPerMarket}`,
        );
      }
      stages.exposureMs = now() - t;
      t = now();
    }

    // 5. Estado del jugador: retención de fondos (si se aceptó) + contadores de riesgo.
    const accepted = decision === 'ACCEPTED';
    const upd = await tx.query<{ balance: string; reserved: string }>(
      `WITH upd AS (
         UPDATE players SET
           reserved = reserved + $2::numeric,
           risk_level = $3, risk_score = $4, risk_signals = $5,
           requests_analyzed = requests_analyzed + 1,
           accepted_count = accepted_count + $6::int,
           rejected_count = rejected_count + $7::int,
           accepted_stake_sum = accepted_stake_sum + $8::numeric,
           velocity_window = $9, velocity_cur = $10, velocity_prev = $11,
           updated_at = now()
         WHERE id = $1
         RETURNING balance, reserved
       ), led AS (
         INSERT INTO ledger_entries (player_id, bet_id, type, balance_delta, reserved_delta)
         SELECT $1, $12, 'RESERVE', 0, $2::numeric WHERE $13::boolean
       )
       SELECT balance, reserved FROM upd`,
      [
        req.playerId,
        accepted ? req.stake : '0',
        a.playerLevel,
        a.playerScore,
        JSON.stringify(a.playerSignals),
        accepted ? 1 : 0,
        accepted ? 0 : 1,
        accepted ? req.stake : '0',
        a.velocityNext.window,
        a.velocityNext.cur,
        a.velocityNext.prev,
        req.reserveId,
        accepted,
      ],
    );
    stages.updatePlayerMs = now() - t;
    const row = upd.rows[0]!;
    return {
      reserveId: req.reserveId,
      decision,
      riskLevel: a.level,
      reasons,
      signals: a.signals,
      balance: row.balance,
      available: available(row.balance, row.reserved),
      replayed: false,
    };
  }

  private async lockPlayer(tx: Tx, playerId: string, currency: string): Promise<PlayerRow> {
    const sql = 'SELECT * FROM players WHERE id = $1 FOR UPDATE';
    let res = await tx.query<PlayerRow>(sql, [playerId]);
    if (!res.rows[0]) {
      // Jugador desconocido: se crea con saldo simulado (supuesto documentado en el README).
      await tx.query(
        `WITH ins AS (
           INSERT INTO players (id, currency, balance) VALUES ($1, $2, $3::numeric)
           ON CONFLICT (id) DO NOTHING RETURNING id, balance
         )
         INSERT INTO ledger_entries (player_id, type, balance_delta, reserved_delta)
         SELECT id, 'DEPOSIT', balance, 0 FROM ins`,
        [playerId, currency, this.opts.defaultPlayerBalance],
      );
      res = await tx.query<PlayerRow>(sql, [playerId]);
    }
    return res.rows[0]!;
  }

  private async findBet(reserveId: string): Promise<BetWithPlayer | null> {
    const res = await this.db.query<BetWithPlayer>(
      `SELECT b.*, p.balance, p.reserved FROM bets b JOIN players p ON p.id = b.player_id WHERE b.reserve_id = $1`,
      [reserveId],
    );
    return res.rows[0] ?? null;
  }

  private replayReserve(row: BetWithPlayer, req: ReserveRequest): ReserveResponse {
    if (row.player_id !== req.playerId || toCents(row.stake) !== toCents(req.stake)) {
      throw new WalletError(
        409,
        'RESERVE_ID_CONFLICT',
        `reserveId ${req.reserveId} ya se usó con otro jugador o monto`,
      );
    }
    return {
      reserveId: row.reserve_id,
      decision: row.decision,
      riskLevel: row.risk_level,
      reasons: row.reasons,
      signals: row.signals,
      balance: row.balance,
      available: available(row.balance, row.reserved),
      replayed: true,
    };
  }

  // ------------------------------------------------------------------ debit

  async debit(reserveId: string): Promise<TransitionResponse> {
    const t0 = performance.now();
    const res = await withTx(this.db, async (tx) => {
      const bet = await this.lockBet(tx, reserveId);
      if (!bet) throw new WalletError(404, 'BET_NOT_FOUND', `No existe la apuesta ${reserveId}`);
      if (bet.state === 'REJECTED') throw new WalletError(409, 'BET_REJECTED', 'La apuesta fue rechazada: no se puede cobrar');
      if (bet.state === 'CANCELLED') throw new WalletError(409, 'BET_CANCELLED', 'La apuesta fue cancelada: no se puede cobrar');
      if (bet.state !== 'RESERVED') {
        // DEBITED o SETTLED: el cobro ya se hizo. Reintento idempotente.
        return this.currentState(tx, bet, true);
      }

      const stake = bet.stake;
      const p = await tx.query<{ balance: string; reserved: string }>(
        `WITH b AS (
           UPDATE bets SET state = 'DEBITED', debited_at = now() WHERE reserve_id = $1
         ), l AS (
           INSERT INTO ledger_entries (player_id, bet_id, type, balance_delta, reserved_delta)
           VALUES ($2, $1, 'DEBIT', -$3::numeric, -$3::numeric)
         )
         UPDATE players SET balance = balance - $3::numeric, reserved = reserved - $3::numeric, updated_at = now()
          WHERE id = $2 RETURNING balance, reserved`,
        [bet.reserve_id, bet.player_id, stake],
      );
      let out: TransitionResponse = {
        reserveId,
        status: 'DEBITED',
        balance: p.rows[0]!.balance,
        available: available(p.rows[0]!.balance, p.rows[0]!.reserved),
        replayed: false,
      };

      // ¿Llegó el resultado antes que el cobro? Ahora se puede aplicar.
      const pend = await tx.query<{ result: 'WON' | 'LOST'; payout: string | null }>(
        'SELECT result, payout FROM pending_settlements WHERE reserve_id = $1 FOR UPDATE',
        [reserveId],
      );
      const pending = pend.rows[0];
      if (pending) {
        if (pending.result === 'WON' && toCents(pending.payout!) > toCents(bet.potential_payout)) {
          // Se conserva el resultado para revisión manual; no se paga más que el pago potencial.
          this.log.error({ reserveId, payout: pending.payout }, 'resultado pendiente con pago mayor al potencial: no se aplica');
        } else {
          await tx.query('DELETE FROM pending_settlements WHERE reserve_id = $1', [reserveId]);
          out = await this.applySettle(tx, { ...bet, state: 'DEBITED' }, pending.result, pending.payout);
        }
      }
      return out;
    });
    this.metrics.observe('debit.totalMs', performance.now() - t0);
    this.metrics.inc(res.replayed ? 'debit.replayed' : 'debit.ok');
    return res;
  }

  // ----------------------------------------------------------------- settle

  async settle(req: SettleRequest): Promise<TransitionResponse> {
    const t0 = performance.now();
    const payout = req.result === 'WON' ? req.payout! : null;
    const res = await withTx(this.db, async (tx) => {
      const bet = await this.lockBet(tx, req.reserveId);

      if (!bet || bet.state === 'RESERVED') {
        // Llegó antes que el cobro (o antes que la apuesta): se guarda de forma durable.
        if (bet && payout && toCents(payout) > toCents(bet.potential_payout)) {
          throw new WalletError(422, 'PAYOUT_ABOVE_POTENTIAL', `payout ${payout} supera el pago potencial ${bet.potential_payout}`);
        }
        const ins = await tx.query(
          `INSERT INTO pending_settlements (reserve_id, result, payout) VALUES ($1, $2, $3::numeric)
           ON CONFLICT (reserve_id) DO NOTHING`,
          [req.reserveId, req.result, payout],
        );
        let replayed = false;
        if (!ins.rowCount) {
          replayed = true;
          const prev = await tx.query<{ result: string; payout: string | null }>(
            'SELECT result, payout FROM pending_settlements WHERE reserve_id = $1',
            [req.reserveId],
          );
          const p = prev.rows[0]!;
          if (p.result !== req.result || (p.payout ? toCents(p.payout) : null) !== (payout ? toCents(payout) : null)) {
            throw new WalletError(409, 'SETTLE_CONFLICT', 'Ya hay un resultado pendiente distinto para esta apuesta');
          }
        }
        if (!bet) return { reserveId: req.reserveId, status: 'PENDING_DEBIT' as const, balance: null, available: null, replayed };
        const cur = await this.currentState(tx, bet, replayed);
        return { ...cur, status: 'PENDING_DEBIT' as const };
      }

      if (bet.state === 'REJECTED') throw new WalletError(409, 'BET_REJECTED', 'La apuesta fue rechazada: no se puede liquidar');
      if (bet.state === 'CANCELLED') throw new WalletError(409, 'BET_CANCELLED', 'La apuesta fue cancelada: no se puede liquidar');
      if (bet.state === 'SETTLED') {
        const same =
          bet.settle_result === req.result &&
          (bet.settle_payout ? toCents(bet.settle_payout) : null) === (payout ? toCents(payout) : null);
        if (!same) throw new WalletError(409, 'SETTLE_CONFLICT', 'La apuesta ya fue liquidada con otro resultado');
        return this.currentState(tx, bet, true);
      }

      // DEBITED: liquidación normal.
      if (payout && toCents(payout) > toCents(bet.potential_payout)) {
        throw new WalletError(422, 'PAYOUT_ABOVE_POTENTIAL', `payout ${payout} supera el pago potencial ${bet.potential_payout}`);
      }
      return this.applySettle(tx, bet, req.result, payout);
    });
    this.metrics.observe('settle.totalMs', performance.now() - t0);
    this.metrics.inc(res.status === 'PENDING_DEBIT' ? 'settle.pending' : res.replayed ? 'settle.replayed' : 'settle.ok');
    return res;
  }

  private async applySettle(
    tx: Tx,
    bet: BetRow,
    result: 'WON' | 'LOST',
    payout: string | null,
  ): Promise<TransitionResponse> {
    const won = result === 'WON';
    const paid = won ? payout! : null;
    const p = await tx.query<{ balance: string; reserved: string }>(
      `WITH b AS (
         UPDATE bets SET state = 'SETTLED', settle_result = $3, settle_payout = $4::numeric, settled_at = now()
          WHERE reserve_id = $1
       ), l AS (
         INSERT INTO ledger_entries (player_id, bet_id, type, balance_delta, reserved_delta)
         SELECT $2, $1, 'PAYOUT', $4::numeric, 0 WHERE $5::boolean
       )
       UPDATE players SET
         balance = balance + COALESCE($4::numeric, 0),
         settled_count = settled_count + 1,
         won_count = won_count + $6::int,
         settled_stake_sum = settled_stake_sum + $7::numeric,
         settled_paid_sum = settled_paid_sum + COALESCE($4::numeric, 0),
         updated_at = now()
        WHERE id = $2 RETURNING balance, reserved`,
      [bet.reserve_id, bet.player_id, result, won ? paid : null, won, won ? 1 : 0, bet.stake],
    );
    await this.releaseExposure(tx, bet);
    const row = p.rows[0]!;
    return {
      reserveId: bet.reserve_id,
      status: 'SETTLED',
      balance: row.balance,
      available: available(row.balance, row.reserved),
      replayed: false,
    };
  }

  // ----------------------------------------------------------------- cancel

  async cancel(reserveId: string): Promise<TransitionResponse> {
    const t0 = performance.now();
    const res = await withTx(this.db, async (tx) => {
      const bet = await this.lockBet(tx, reserveId);
      if (!bet) throw new WalletError(404, 'BET_NOT_FOUND', `No existe la apuesta ${reserveId}`);
      if (bet.state === 'CANCELLED' || bet.state === 'REJECTED') return this.currentState(tx, bet, true);
      if (bet.state === 'SETTLED') {
        throw new WalletError(409, 'BET_SETTLED', 'La apuesta ya fue liquidada: no se puede anular');
      }

      const wasDebited = bet.state === 'DEBITED';
      const p = await tx.query<{ balance: string; reserved: string }>(
        `WITH b AS (
           UPDATE bets SET state = 'CANCELLED', cancelled_at = now() WHERE reserve_id = $1
         ), l AS (
           INSERT INTO ledger_entries (player_id, bet_id, type, balance_delta, reserved_delta)
           VALUES ($2, $1, $4, CASE WHEN $4 = 'REFUND' THEN $3::numeric ELSE 0 END,
                                   CASE WHEN $4 = 'RELEASE' THEN -$3::numeric ELSE 0 END)
         )
         UPDATE players SET
           balance = balance + CASE WHEN $4 = 'REFUND' THEN $3::numeric ELSE 0 END,
           reserved = reserved - CASE WHEN $4 = 'RELEASE' THEN $3::numeric ELSE 0 END,
           updated_at = now()
          WHERE id = $2 RETURNING balance, reserved`,
        [bet.reserve_id, bet.player_id, bet.stake, wasDebited ? 'REFUND' : 'RELEASE'],
      );
      await this.releaseExposure(tx, bet);
      const row = p.rows[0]!;
      return {
        reserveId,
        status: 'CANCELLED' as const,
        balance: row.balance,
        available: available(row.balance, row.reserved),
        replayed: false,
      };
    });
    this.metrics.observe('cancel.totalMs', performance.now() - t0);
    this.metrics.inc(res.replayed ? 'cancel.replayed' : 'cancel.ok');
    return res;
  }

  // ---------------------------------------------------------------- helpers

  private async lockBet(tx: Tx, reserveId: string): Promise<BetRow | null> {
    const res = await tx.query<BetRow>('SELECT * FROM bets WHERE reserve_id = $1 FOR UPDATE', [reserveId]);
    return res.rows[0] ?? null;
  }

  private async currentState(tx: Tx, bet: BetRow, replayed: boolean): Promise<TransitionResponse> {
    const p = await tx.query<{ balance: string; reserved: string }>(
      'SELECT balance, reserved FROM players WHERE id = $1',
      [bet.player_id],
    );
    const row = p.rows[0]!;
    return {
      reserveId: bet.reserve_id,
      status: bet.state,
      balance: row.balance,
      available: available(row.balance, row.reserved),
      replayed,
    };
  }

  /** Devuelve a la casa su margen de exposición cuando la apuesta deja de estar abierta. */
  private async releaseExposure(tx: Tx, bet: BetRow): Promise<void> {
    if (bet.exposure_shard === null || toCents(bet.exposure_amount) === 0) return;
    const { events, markets } = sortedMarkets(bet.selections);
    await tx.query(
      `UPDATE exposure e SET liability = GREATEST(e.liability - $3::numeric, 0)
         FROM unnest($1::text[], $2::text[]) AS t(event_id, market)
        WHERE e.event_id = t.event_id AND e.market = t.market AND e.shard = $4`,
      [events, markets, bet.exposure_amount, bet.exposure_shard],
    );
  }
}

const round = (n: number) => Math.round(n * 100) / 100;
