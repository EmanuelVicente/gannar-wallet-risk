/**
 * Dinero siempre como enteros en centavos dentro del código (nunca `float`).
 * En la base de datos se guarda como NUMERIC(18,2) y por la API viaja como string decimal.
 */

const MONEY_RE = /^\d{1,13}(\.\d{1,2})?$/;

export function isMoneyString(value: string): boolean {
  return MONEY_RE.test(value);
}

/** "20.50" -> 2050. Lanza si el formato no es válido. */
export function toCents(value: string): number {
  if (!MONEY_RE.test(value)) {
    throw new Error(`Monto inválido: ${value}`);
  }
  const [whole, frac = ''] = value.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** 2050 -> "20.50" */
export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

/** Normaliza lo que devuelve Postgres para NUMERIC ("20.5" o "20.50") a 2 decimales. */
export function normalizeMoney(value: string | number): string {
  return fromCents(Math.round(Number(value) * 100));
}
