import { z } from 'zod';

/**
 * Configuración de riesgo editable por el operador sin desplegar.
 * Se guarda como JSON en Postgres (tabla risk_rules) y cada cambio queda en rule_changes.
 *
 * Modelo (ver README, sección "Reglas de riesgo"):
 *  1. Señales de COMPORTAMIENTO del jugador (velocidad, tasa de acierto, rentabilidad) suman puntos
 *     y definen el NIVEL del jugador: LOW / MEDIUM / HIGH / BLOCKED.
 *  2. Señales de la APUESTA (salto de monto, cuota en vivo alta, combinada larga, pago alto) pueden
 *     escalar el nivel solo para esa apuesta.
 *  3. Cada nivel tiene límites duros (monto, pago, selecciones, cuotas en vivo). Si se incumple alguno, se rechaza.
 *  4. Aparte, la exposición de la casa por evento y mercado nunca puede superar un tope global.
 */

const positive = z.number().positive();
const nonNegative = z.number().min(0);

const threshold = z.object({ threshold: positive, points: nonNegative });

export const LevelLimitsSchema = z.object({
  maxStake: positive,
  maxPayout: positive,
  maxSelections: z.number().int().min(1).max(30),
  /** Cuota máxima permitida en una selección en vivo. */
  maxLiveOdds: positive,
  allowLive: z.boolean(),
});

export const RiskConfigSchema = z
  .object({
    /** Tope de pérdida potencial acumulada de la casa por evento + mercado. */
    exposureLimitPerMarket: positive,
    behavior: z.object({
      velocityWarn: threshold,
      velocityHigh: threshold,
      /** Cantidad mínima de apuestas liquidadas antes de evaluar el historial. */
      minSettledForHistory: z.number().int().min(1),
      winRateWarn: threshold,
      winRateHigh: threshold,
      /** Pagado / apostado en apuestas liquidadas. 1.5 = el jugador cobra 1.5 por cada 1 apostado. */
      profitRatioHigh: threshold,
    }),
    bet: z.object({
      stakeSpike: threshold,
      stakeVsAvailable: threshold,
      liveOddsWarn: threshold,
      parlayLegs: threshold,
      highPayout: threshold,
    }),
    levelThresholds: z.object({
      medium: positive,
      high: positive,
      blocked: positive,
    }),
    limits: z.object({
      LOW: LevelLimitsSchema,
      MEDIUM: LevelLimitsSchema,
      HIGH: LevelLimitsSchema,
    }),
  })
  .refine(
    (c) =>
      c.levelThresholds.medium < c.levelThresholds.high &&
      c.levelThresholds.high < c.levelThresholds.blocked,
    { message: 'Los umbrales de nivel deben cumplir medium < high < blocked', path: ['levelThresholds'] },
  )
  .refine((c) => c.behavior.velocityWarn.threshold < c.behavior.velocityHigh.threshold, {
    message: 'velocityWarn debe ser menor que velocityHigh',
    path: ['behavior', 'velocityWarn'],
  })
  .refine((c) => c.behavior.winRateWarn.threshold < c.behavior.winRateHigh.threshold, {
    message: 'winRateWarn debe ser menor que winRateHigh',
    path: ['behavior', 'winRateWarn'],
  })
  .refine(
    (c) =>
      c.limits.LOW.maxStake >= c.limits.MEDIUM.maxStake &&
      c.limits.MEDIUM.maxStake >= c.limits.HIGH.maxStake &&
      c.limits.LOW.maxPayout >= c.limits.MEDIUM.maxPayout &&
      c.limits.MEDIUM.maxPayout >= c.limits.HIGH.maxPayout,
    { message: 'Los límites deben ser más estrictos a mayor riesgo (LOW >= MEDIUM >= HIGH)', path: ['limits'] },
  );

export type RiskConfig = z.infer<typeof RiskConfigSchema>;
export type LevelLimits = z.infer<typeof LevelLimitsSchema>;

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  exposureLimitPerMarket: 100_000,
  behavior: {
    velocityWarn: { threshold: 10, points: 2 },
    velocityHigh: { threshold: 25, points: 4 },
    minSettledForHistory: 15,
    winRateWarn: { threshold: 0.65, points: 2 },
    winRateHigh: { threshold: 0.8, points: 4 },
    profitRatioHigh: { threshold: 1.5, points: 3 },
  },
  bet: {
    stakeSpike: { threshold: 5, points: 2 },
    stakeVsAvailable: { threshold: 0.5, points: 1 },
    liveOddsWarn: { threshold: 5, points: 2 },
    parlayLegs: { threshold: 5, points: 1 },
    highPayout: { threshold: 5_000, points: 2 },
  },
  levelThresholds: { medium: 3, high: 6, blocked: 10 },
  limits: {
    LOW: { maxStake: 500, maxPayout: 10_000, maxSelections: 10, maxLiveOdds: 50, allowLive: true },
    MEDIUM: { maxStake: 200, maxPayout: 5_000, maxSelections: 8, maxLiveOdds: 10, allowLive: true },
    HIGH: { maxStake: 50, maxPayout: 1_000, maxSelections: 4, maxLiveOdds: 3, allowLive: true },
  },
};

/**
 * Valida el config contra la infraestructura: la exposición se reparte en `shards` filas por
 * mercado (para no serializar todas las apuestas sobre una sola fila caliente), y cada fila
 * tiene presupuesto exposureLimit / shards. Un pago mayor a ese presupuesto nunca cabría.
 */
export function validateAgainstShards(config: RiskConfig, shards: number): string | null {
  const budget = config.exposureLimitPerMarket / shards;
  for (const level of ['LOW', 'MEDIUM', 'HIGH'] as const) {
    if (config.limits[level].maxPayout > budget) {
      return `limits.${level}.maxPayout (${config.limits[level].maxPayout}) no puede superar exposureLimitPerMarket / ${shards} = ${budget}`;
    }
  }
  return null;
}
