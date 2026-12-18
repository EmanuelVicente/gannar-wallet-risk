/** Fecha de una columna timestamptz (pg devuelve `Date`) a ISO 8601. */
export const iso = (v: Date | string): string => new Date(v).toISOString();

export const isoOrNull = (v: Date | string | null): string | null => (v ? iso(v) : null);
