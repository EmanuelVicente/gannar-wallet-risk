import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, type Selection } from '@gannar/shared';
import {
  assess,
  estimateVelocity,
  levelFromScore,
  rollVelocity,
  type PlayerRiskState,
} from '../src/modules/risk/engine';

const NOW = Date.UTC(2026, 11, 18, 12, 0, 30); // 30 s dentro de una ventana de 60 s
const WINDOW = Math.floor(NOW / 60_000);

const player = (over: Partial<PlayerRiskState> = {}): PlayerRiskState => ({
  currency: 'USD',
  balanceCents: 100_000,
  reservedCents: 0,
  acceptedCount: 0,
  acceptedStakeSumCents: 0,
  settledCount: 0,
  wonCount: 0,
  settledStakeSumCents: 0,
  settledPaidSumCents: 0,
  velocity: { window: WINDOW, cur: 0, prev: 0 },
  ...over,
});

const sel = (over: Partial<Selection> = {}): Selection => ({
  eventId: 'E-1',
  market: 'Ganador',
  odds: '2.00',
  isLive: false,
  ...over,
});

const bet = (over: Partial<Parameters<typeof assess>[2]> = {}) => ({
  currency: 'USD',
  stakeCents: 2000,
  payoutCents: 4000,
  selections: [sel()],
  ...over,
});

const cfg = DEFAULT_RISK_CONFIG;

describe('niveles por puntaje', () => {
  it('respeta los umbrales configurados', () => {
    expect(levelFromScore(0, cfg.levelThresholds)).toBe('LOW');
    expect(levelFromScore(3, cfg.levelThresholds)).toBe('MEDIUM');
    expect(levelFromScore(6, cfg.levelThresholds)).toBe('HIGH');
    expect(levelFromScore(10, cfg.levelThresholds)).toBe('BLOCKED');
  });
});

describe('velocidad (ventana deslizante)', () => {
  it('avanza ventanas y descarta lo viejo', () => {
    expect(rollVelocity({ window: 5, cur: 7, prev: 3 }, 6 * 60_000)).toEqual({ window: 6, cur: 0, prev: 7 });
    expect(rollVelocity({ window: 5, cur: 7, prev: 3 }, 9 * 60_000)).toEqual({ window: 9, cur: 0, prev: 0 });
  });
  it('pondera la ventana anterior según el avance dentro de la actual', () => {
    expect(estimateVelocity({ window: 1, cur: 4, prev: 10 }, 60_000 + 30_000)).toBeCloseTo(9);
  });
});

describe('decisión', () => {
  it('acepta una apuesta normal de un jugador sin historial', () => {
    const a = assess(cfg, player(), bet(), NOW);
    expect(a.decision).toBe('ACCEPTED');
    expect(a.level).toBe('LOW');
    expect(a.reasons).toEqual([]);
  });

  it('rechaza por monto sobre el límite del nivel', () => {
    const a = assess(cfg, player(), bet({ stakeCents: 60_000, payoutCents: 120_000 }), NOW);
    expect(a.decision).toBe('REJECTED');
    expect(a.reasons.map((r) => r.code)).toContain('STAKE_ABOVE_LIMIT');
  });

  it('un jugador veloz sube de nivel y se le aplican límites más estrictos', () => {
    const fast = player({ velocity: { window: WINDOW, cur: 30, prev: 0 } });
    const a = assess(cfg, fast, bet({ stakeCents: 30_000, payoutCents: 60_000 }), NOW);
    expect(a.playerLevel).toBe('HIGH');
    expect(a.playerSignals.map((s) => s.code)).toEqual(['VELOCITY_HIGH']);
    expect(a.reasons.map((r) => r.code)).toContain('STAKE_ABOVE_LIMIT'); // 300 > 50 (HIGH)
  });

  it('historial: tasa de aciertos y rentabilidad anómalas escalan a HIGH', () => {
    const sharp = player({
      settledCount: 30,
      wonCount: 26,
      settledStakeSumCents: 300_000,
      settledPaidSumCents: 600_000,
    });
    const a = assess(cfg, sharp, bet(), NOW);
    expect(a.playerSignals.map((s) => s.code).sort()).toEqual(['PROFIT_RATIO_HIGH', 'WIN_RATE_HIGH']);
    expect(a.playerLevel).toBe('HIGH');
  });

  it('no evalúa historial sin suficientes apuestas liquidadas', () => {
    const a = assess(cfg, player({ settledCount: 5, wonCount: 5 }), bet(), NOW);
    expect(a.playerSignals).toEqual([]);
  });

  it('una señal de la apuesta escala el nivel solo para esa decisión', () => {
    const p = player({ acceptedCount: 10, acceptedStakeSumCents: 10_000 }); // promedio 10.00
    const a = assess(
      cfg,
      p,
      bet({
        stakeCents: 40_000, // 4000% del promedio y 40% del disponible
        payoutCents: 40_000 * 4,
        selections: [sel({ odds: '4.00' })],
      }),
      NOW,
    );
    expect(a.signals.map((s) => s.code)).toContain('STAKE_SPIKE');
    expect(a.playerLevel).toBe('LOW');
  });

  it('en vivo con cuota alta: señal y límite por nivel', () => {
    const live = bet({
      stakeCents: 1000,
      payoutCents: 20_000,
      selections: [sel({ odds: '20.00', isLive: true })],
    });
    const a = assess(cfg, player(), live, NOW);
    expect(a.signals.map((s) => s.code)).toContain('LIVE_HIGH_ODDS');
    expect(a.decision).toBe('ACCEPTED'); // LOW permite hasta 50

    const high = assess(
      cfg,
      player({ settledCount: 30, wonCount: 26, settledStakeSumCents: 100_000, settledPaidSumCents: 200_000 }),
      live,
      NOW,
    );
    expect(high.reasons.map((r) => r.code)).toContain('LIVE_ODDS_ABOVE_LIMIT');
  });

  it('un jugador con puntaje >= blocked queda bloqueado', () => {
    const p = player({
      velocity: { window: WINDOW, cur: 40, prev: 0 }, // +6
      settledCount: 40,
      wonCount: 38, // +4
      settledStakeSumCents: 100_000,
      settledPaidSumCents: 300_000, // +3
    });
    const a = assess(cfg, p, bet(), NOW);
    expect(a.playerLevel).toBe('BLOCKED');
    expect(a.reasons.map((r) => r.code)).toContain('PLAYER_BLOCKED');
  });

  it('no confía en potentialPayout del proveedor', () => {
    const a = assess(cfg, player(), bet({ payoutCents: 400_000 }), NOW);
    expect(a.reasons.map((r) => r.code)).toContain('PAYOUT_MISMATCH');
  });

  it('tolera el redondeo de cuotas en combinadas (ejemplo del enunciado)', () => {
    const a = assess(
      cfg,
      player(),
      bet({
        stakeCents: 2000,
        payoutCents: 18_400,
        selections: [sel({ odds: '2.30' }), sel({ eventId: 'E-71', market: 'Más de 2.5 goles', odds: '4.00', isLive: true })],
      }),
      NOW,
    );
    expect(a.decision).toBe('ACCEPTED');
  });

  it('rechaza selecciones duplicadas y moneda distinta', () => {
    const a = assess(cfg, player(), bet({ currency: 'EUR', selections: [sel(), sel()], payoutCents: 8000 }), NOW);
    const codes = a.reasons.map((r) => r.code);
    expect(codes).toContain('CURRENCY_MISMATCH');
    expect(codes).toContain('DUPLICATE_SELECTION');
  });

  it('cuenta la solicitud rechazada en la velocidad', () => {
    const a = assess(cfg, player(), bet({ stakeCents: 999_999, payoutCents: 1_999_998 }), NOW);
    expect(a.decision).toBe('REJECTED');
    expect(a.velocityNext.cur).toBe(1);
  });
});
