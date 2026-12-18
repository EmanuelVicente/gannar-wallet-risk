import {
  fromCents,
  type LevelLimits,
  type RejectionReason,
  type RiskConfig,
  type RiskLevel,
  type RiskSignal,
  type Selection,
} from '@gannar/shared';

/**
 * Motor de riesgo: funciones PURAS (sin I/O). Reciben el estado del jugador (leído bajo el
 * bloqueo de su fila) y la apuesta, y devuelven la decisión con todo lo necesario para
 * explicarla. Que sea puro lo hace testeable sin base de datos y determinista.
 */

export const VELOCITY_WINDOW_MS = 60_000;

export interface VelocityState {
  /** Índice de ventana: floor(epochMs / 60000). */
  window: number;
  cur: number;
  prev: number;
}

export interface PlayerRiskState {
  currency: string;
  balanceCents: number;
  reservedCents: number;
  acceptedCount: number;
  acceptedStakeSumCents: number;
  settledCount: number;
  wonCount: number;
  settledStakeSumCents: number;
  settledPaidSumCents: number;
  velocity: VelocityState;
}

export interface BetInput {
  currency: string;
  stakeCents: number;
  payoutCents: number;
  selections: Selection[];
}

export interface Assessment {
  decision: 'ACCEPTED' | 'REJECTED';
  /** Nivel con el que se evaluó esta apuesta (puede ser mayor al del jugador). */
  level: RiskLevel;
  score: number;
  /** Nivel del jugador solo por comportamiento (es el que se guarda y se muestra). */
  playerLevel: RiskLevel;
  playerScore: number;
  playerSignals: RiskSignal[];
  /** Todas las señales de esta decisión (jugador + apuesta). */
  signals: RiskSignal[];
  reasons: RejectionReason[];
  velocityNext: VelocityState;
  velocityEstimate: number;
}

const LEVEL_ORDER: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, BLOCKED: 3 };

export function maxLevel(a: RiskLevel, b: RiskLevel): RiskLevel {
  return LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b;
}

export function levelFromScore(score: number, t: RiskConfig['levelThresholds']): RiskLevel {
  if (score >= t.blocked) return 'BLOCKED';
  if (score >= t.high) return 'HIGH';
  if (score >= t.medium) return 'MEDIUM';
  return 'LOW';
}

/** Avanza las ventanas de velocidad hasta `now` sin contar aún la solicitud actual. */
export function rollVelocity(v: VelocityState, nowMs: number): VelocityState {
  const window = Math.floor(nowMs / VELOCITY_WINDOW_MS);
  if (window === v.window) return { ...v };
  if (window === v.window + 1) return { window, cur: 0, prev: v.cur };
  return { window, cur: 0, prev: 0 };
}

/**
 * Apuestas por minuto estimadas con ventana deslizante: la ventana actual completa más la parte
 * de la anterior que aún "cae" dentro del último minuto. `rolled` ya incluye esta solicitud.
 */
export function estimateVelocity(rolled: VelocityState, nowMs: number): number {
  const elapsed = (nowMs % VELOCITY_WINDOW_MS) / VELOCITY_WINDOW_MS;
  return rolled.cur + rolled.prev * (1 - elapsed);
}

const fmt = (n: number, digits = 2) => (Number.isInteger(n) ? String(n) : n.toFixed(digits));

function pickTier(
  value: number,
  warn: { threshold: number; points: number },
  high: { threshold: number; points: number },
): { tier: 'warn' | 'high'; points: number } | null {
  if (value >= high.threshold) return { tier: 'high', points: high.points };
  if (value >= warn.threshold) return { tier: 'warn', points: warn.points };
  return null;
}

/** Producto de cuotas y pago esperado, para no confiar ciegamente en potentialPayout del proveedor. */
export function expectedPayoutCents(stakeCents: number, selections: Selection[]): number {
  const product = selections.reduce((acc, s) => acc * Number(s.odds), 1);
  return Math.round(stakeCents * product);
}

export function assess(
  config: RiskConfig,
  player: PlayerRiskState,
  bet: BetInput,
  nowMs: number,
): Assessment {
  const reasons: RejectionReason[] = [];

  // 1. Velocidad (cuenta también las solicitudes rechazadas: un bot que insiste debe verse).
  const rolled = rollVelocity(player.velocity, nowMs);
  rolled.cur += 1;
  const velocityEstimate = estimateVelocity(rolled, nowMs);

  // 2. Señales de comportamiento -> nivel del jugador.
  const playerSignals: RiskSignal[] = [];
  const b = config.behavior;

  const vel = pickTier(velocityEstimate, b.velocityWarn, b.velocityHigh);
  if (vel) {
    playerSignals.push({
      code: vel.tier === 'high' ? 'VELOCITY_HIGH' : 'VELOCITY_WARN',
      message: `${fmt(velocityEstimate, 1)} solicitudes por minuto (umbral ${fmt(
        vel.tier === 'high' ? b.velocityHigh.threshold : b.velocityWarn.threshold,
      )})`,
      points: vel.points,
      scope: 'player',
    });
  }

  if (player.settledCount >= b.minSettledForHistory) {
    const winRate = player.wonCount / player.settledCount;
    const win = pickTier(winRate, b.winRateWarn, b.winRateHigh);
    if (win) {
      playerSignals.push({
        code: win.tier === 'high' ? 'WIN_RATE_HIGH' : 'WIN_RATE_WARN',
        message: `Acierta ${(winRate * 100).toFixed(0)}% de ${player.settledCount} apuestas liquidadas`,
        points: win.points,
        scope: 'player',
      });
    }
    if (player.settledStakeSumCents > 0) {
      const profitRatio = player.settledPaidSumCents / player.settledStakeSumCents;
      if (profitRatio >= b.profitRatioHigh.threshold) {
        playerSignals.push({
          code: 'PROFIT_RATIO_HIGH',
          message: `Cobró ${fmt(profitRatio)} por cada 1 apostado (umbral ${fmt(b.profitRatioHigh.threshold)})`,
          points: b.profitRatioHigh.points,
          scope: 'player',
        });
      }
    }
  }

  const playerScore = playerSignals.reduce((s, x) => s + x.points, 0);
  const playerLevel = levelFromScore(playerScore, config.levelThresholds);

  // 3. Señales de la apuesta -> pueden escalar el nivel solo para esta decisión.
  const betSignals: RiskSignal[] = [];
  const k = config.bet;
  const availableCents = player.balanceCents - player.reservedCents;

  if (player.acceptedCount >= 5) {
    const avg = player.acceptedStakeSumCents / player.acceptedCount;
    if (avg > 0 && bet.stakeCents >= k.stakeSpike.threshold * avg) {
      betSignals.push({
        code: 'STAKE_SPIKE',
        message: `Monto ${fromCents(bet.stakeCents)} es ${fmt(bet.stakeCents / avg, 1)}x su promedio (${fromCents(Math.round(avg))})`,
        points: k.stakeSpike.points,
        scope: 'bet',
      });
    }
  }
  if (availableCents > 0 && bet.stakeCents / availableCents >= k.stakeVsAvailable.threshold) {
    betSignals.push({
      code: 'STAKE_VS_AVAILABLE',
      message: `Apuesta ${((bet.stakeCents / availableCents) * 100).toFixed(0)}% de su saldo disponible`,
      points: k.stakeVsAvailable.points,
      scope: 'bet',
    });
  }
  const liveHigh = bet.selections.find((s) => s.isLive && Number(s.odds) >= k.liveOddsWarn.threshold);
  if (liveHigh) {
    betSignals.push({
      code: 'LIVE_HIGH_ODDS',
      message: `Selección en vivo con cuota ${liveHigh.odds} (umbral ${fmt(k.liveOddsWarn.threshold)}): riesgo de cuota desactualizada`,
      points: k.liveOddsWarn.points,
      scope: 'bet',
    });
  }
  if (bet.selections.length >= k.parlayLegs.threshold) {
    betSignals.push({
      code: 'LONG_PARLAY',
      message: `Combinada de ${bet.selections.length} selecciones (umbral ${fmt(k.parlayLegs.threshold)})`,
      points: k.parlayLegs.points,
      scope: 'bet',
    });
  }
  if (bet.payoutCents / 100 >= k.highPayout.threshold) {
    betSignals.push({
      code: 'HIGH_PAYOUT',
      message: `Pago potencial ${fromCents(bet.payoutCents)} (umbral ${fmt(k.highPayout.threshold)})`,
      points: k.highPayout.points,
      scope: 'bet',
    });
  }

  const signals = [...playerSignals, ...betSignals];
  const score = signals.reduce((s, x) => s + x.points, 0);
  const level = maxLevel(playerLevel, levelFromScore(score, config.levelThresholds));

  // 4. Validaciones de integridad de la solicitud (no confiar en el proveedor).
  if (bet.currency !== player.currency) {
    reasons.push({
      code: 'CURRENCY_MISMATCH',
      message: `La moneda de la apuesta (${bet.currency}) no coincide con la del jugador (${player.currency})`,
    });
  }
  const seen = new Set<string>();
  for (const s of bet.selections) {
    const key = `${s.eventId}\u0000${s.market}`;
    if (seen.has(key)) {
      reasons.push({
        code: 'DUPLICATE_SELECTION',
        message: `Selección repetida: ${s.eventId} / ${s.market}`,
      });
      break;
    }
    seen.add(key);
  }
  const expected = expectedPayoutCents(bet.stakeCents, bet.selections);
  const tolerance = Math.max(5, Math.round(expected * 0.005));
  if (Math.abs(expected - bet.payoutCents) > tolerance) {
    reasons.push({
      code: 'PAYOUT_MISMATCH',
      message: `potentialPayout ${fromCents(bet.payoutCents)} no coincide con monto x cuotas = ${fromCents(expected)}`,
    });
  }

  // 5. Límites del nivel.
  if (level === 'BLOCKED') {
    reasons.push({
      code: 'PLAYER_BLOCKED',
      message: `Nivel de riesgo BLOCKED (puntaje ${score} >= ${config.levelThresholds.blocked}): no se aceptan apuestas`,
    });
  } else {
    const limits: LevelLimits = config.limits[level];
    if (bet.stakeCents / 100 > limits.maxStake) {
      reasons.push({
        code: 'STAKE_ABOVE_LIMIT',
        message: `Monto ${fromCents(bet.stakeCents)} supera el máximo ${fmt(limits.maxStake)} del nivel ${level}`,
      });
    }
    if (bet.payoutCents / 100 > limits.maxPayout) {
      reasons.push({
        code: 'PAYOUT_ABOVE_LIMIT',
        message: `Pago potencial ${fromCents(bet.payoutCents)} supera el máximo ${fmt(limits.maxPayout)} del nivel ${level}`,
      });
    }
    if (bet.selections.length > limits.maxSelections) {
      reasons.push({
        code: 'TOO_MANY_SELECTIONS',
        message: `${bet.selections.length} selecciones superan el máximo ${limits.maxSelections} del nivel ${level}`,
      });
    }
    const live = bet.selections.filter((s) => s.isLive);
    if (live.length > 0 && !limits.allowLive) {
      reasons.push({ code: 'LIVE_NOT_ALLOWED', message: `El nivel ${level} no permite apuestas en vivo` });
    } else if (live.some((s) => Number(s.odds) > limits.maxLiveOdds)) {
      const worst = live.reduce((a, s) => (Number(s.odds) > Number(a.odds) ? s : a));
      reasons.push({
        code: 'LIVE_ODDS_ABOVE_LIMIT',
        message: `Cuota en vivo ${worst.odds} supera el máximo ${fmt(limits.maxLiveOdds)} del nivel ${level}`,
      });
    }
  }

  // 6. Fondos.
  if (bet.stakeCents > availableCents) {
    reasons.push({
      code: 'INSUFFICIENT_FUNDS',
      message: `Saldo disponible ${fromCents(availableCents)} menor al monto ${fromCents(bet.stakeCents)}`,
    });
  }

  return {
    decision: reasons.length === 0 ? 'ACCEPTED' : 'REJECTED',
    level,
    score,
    playerLevel,
    playerScore,
    playerSignals,
    signals,
    reasons,
    velocityNext: rolled,
    velocityEstimate,
  };
}
