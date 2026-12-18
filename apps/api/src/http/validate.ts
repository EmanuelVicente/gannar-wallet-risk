import { z, type ZodType } from 'zod';
import { AppError } from '../errors';

/** Valida con zod y, si falla, lanza un 400 INVALID_REQUEST con el detalle por campo. */
export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new AppError(
      400,
      'INVALID_REQUEST',
      r.error.issues.map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`).join('; '),
    );
  }
  return r.data;
}

/** Paginación por límite y desplazamiento (query string). */
export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);
