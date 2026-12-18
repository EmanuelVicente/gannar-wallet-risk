export const money = (v: string | number | null | undefined, currency = 'USD') => {
  if (v === null || v === undefined) return '—';
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency, minimumFractionDigits: 2 }).format(Number(v));
};

export const num = (v: number | string | null | undefined) =>
  v === null || v === undefined ? '—' : new Intl.NumberFormat('es-AR').format(Number(v));

export const time = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString('es-AR', { hour12: false }) : '—';

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('es-AR', { hour12: false }) : '—';

export type Level = 'LOW' | 'MEDIUM' | 'HIGH' | 'BLOCKED';

export const LEVEL_LABEL: Record<Level, string> = {
  LOW: 'Bajo',
  MEDIUM: 'Medio',
  HIGH: 'Alto',
  BLOCKED: 'Bloqueado',
};

/** Pago potencial calculado igual que el servicio: monto x producto de cuotas, en centavos. */
export function computePayout(stake: number, odds: string[]): string {
  const cents = Math.round(stake * 100);
  const product = odds.reduce((a, o) => a * Number(o), 1);
  const payout = Math.round(cents * product);
  return `${Math.floor(payout / 100)}.${String(payout % 100).padStart(2, '0')}`;
}

export const REASON_TEXT: Record<string, string> = {
  STAKE_ABOVE_LIMIT: 'Monto sobre el límite',
  PAYOUT_ABOVE_LIMIT: 'Pago sobre el límite',
  TOO_MANY_SELECTIONS: 'Demasiadas selecciones',
  LIVE_NOT_ALLOWED: 'En vivo no permitido',
  LIVE_ODDS_ABOVE_LIMIT: 'Cuota en vivo muy alta',
  PLAYER_BLOCKED: 'Jugador bloqueado',
  INSUFFICIENT_FUNDS: 'Fondos insuficientes',
  EXPOSURE_LIMIT: 'Exposición de la casa',
  PAYOUT_MISMATCH: 'Pago no coincide con cuotas',
  CURRENCY_MISMATCH: 'Moneda distinta',
  DUPLICATE_SELECTION: 'Selección repetida',
};
