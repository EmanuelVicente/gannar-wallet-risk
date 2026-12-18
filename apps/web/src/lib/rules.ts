import { LEVEL_LABEL } from '@/lib/format';

export type Spec = { path: string; label: string; hint?: string; bool?: boolean };
export type Section = { title: string; hint: string; fields: Spec[] };

export const SECTIONS: Section[] = [
  {
    title: 'Exposición de la casa',
    hint: 'Pérdida potencial acumulada máxima por evento y mercado. Cada apuesta aceptada suma (pago potencial − monto).',
    fields: [{ path: 'exposureLimitPerMarket', label: 'Tope por evento y mercado' }],
  },
  {
    title: 'Señales de comportamiento (definen el nivel del jugador)',
    hint: 'Cada señal suma puntos al superar su umbral. El puntaje total determina el nivel.',
    fields: [
      { path: 'behavior.velocityWarn.threshold', label: 'Velocidad: umbral de alerta (apuestas/min)' },
      { path: 'behavior.velocityWarn.points', label: 'Velocidad: puntos de alerta' },
      { path: 'behavior.velocityHigh.threshold', label: 'Velocidad: umbral alto (apuestas/min)' },
      { path: 'behavior.velocityHigh.points', label: 'Velocidad: puntos alto' },
      { path: 'behavior.minSettledForHistory', label: 'Apuestas liquidadas mínimas para evaluar historial' },
      { path: 'behavior.winRateWarn.threshold', label: 'Tasa de acierto: umbral de alerta (0-1)' },
      { path: 'behavior.winRateWarn.points', label: 'Tasa de acierto: puntos de alerta' },
      { path: 'behavior.winRateHigh.threshold', label: 'Tasa de acierto: umbral alto (0-1)' },
      { path: 'behavior.winRateHigh.points', label: 'Tasa de acierto: puntos alto' },
      { path: 'behavior.profitRatioHigh.threshold', label: 'Rentabilidad (cobrado / apostado): umbral' },
      { path: 'behavior.profitRatioHigh.points', label: 'Rentabilidad: puntos' },
    ],
  },
  {
    title: 'Señales de la apuesta (escalan el nivel solo para esa apuesta)',
    hint: 'Describen la apuesta puntual, no el historial del jugador.',
    fields: [
      { path: 'bet.stakeSpike.threshold', label: 'Salto de monto: veces su promedio' },
      { path: 'bet.stakeSpike.points', label: 'Salto de monto: puntos' },
      { path: 'bet.stakeVsAvailable.threshold', label: 'Monto sobre saldo disponible (0-1)' },
      { path: 'bet.stakeVsAvailable.points', label: 'Monto sobre saldo: puntos' },
      { path: 'bet.liveOddsWarn.threshold', label: 'Cuota en vivo alta: umbral' },
      { path: 'bet.liveOddsWarn.points', label: 'Cuota en vivo alta: puntos' },
      { path: 'bet.parlayLegs.threshold', label: 'Combinada larga: selecciones' },
      { path: 'bet.parlayLegs.points', label: 'Combinada larga: puntos' },
      { path: 'bet.highPayout.threshold', label: 'Pago potencial alto: umbral' },
      { path: 'bet.highPayout.points', label: 'Pago potencial alto: puntos' },
    ],
  },
  {
    title: 'Umbrales de nivel (puntaje)',
    hint: 'Puntaje mínimo para pasar a cada nivel. Debe cumplirse medio < alto < bloqueado.',
    fields: [
      { path: 'levelThresholds.medium', label: 'Nivel Medio desde' },
      { path: 'levelThresholds.high', label: 'Nivel Alto desde' },
      { path: 'levelThresholds.blocked', label: 'Bloqueado desde' },
    ],
  },
  ...(['LOW', 'MEDIUM', 'HIGH'] as const).map((l) => ({
    title: `Límites del nivel ${LEVEL_LABEL[l]}`,
    hint: l === 'LOW' ? 'Más estrictos a mayor riesgo: Bajo ≥ Medio ≥ Alto.' : '',
    fields: [
      { path: `limits.${l}.maxStake`, label: 'Monto máximo' },
      { path: `limits.${l}.maxPayout`, label: 'Pago potencial máximo' },
      { path: `limits.${l}.maxSelections`, label: 'Selecciones máximas' },
      { path: `limits.${l}.maxLiveOdds`, label: 'Cuota máxima en vivo' },
      { path: `limits.${l}.allowLive`, label: 'Permite apuestas en vivo', bool: true },
    ],
  })),
];

export const getPath = (o: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o);

export function setPath(o: Record<string, unknown>, path: string, v: unknown): Record<string, unknown> {
  const clone = structuredClone(o);
  const keys = path.split('.');
  let cur = clone as Record<string, unknown>;
  for (const k of keys.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  cur[keys.at(-1)!] = v;
  return clone;
}

/** Aplana un objeto anidado a { 'a.b.c': valor } para comparar versiones de reglas. */
export function flatten(o: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else out[prefix] = o;
  return out;
}
