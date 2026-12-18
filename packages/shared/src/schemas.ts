import { z } from 'zod';
import { isMoneyString } from './money';

const money = z
  .string()
  .refine(isMoneyString, 'Debe ser un decimal con hasta 2 decimales, por ejemplo "20.00"');

const positiveMoney = money.refine((v) => Number(v) > 0, 'Debe ser mayor que cero');

const odds = z
  .string()
  .regex(/^\d{1,4}(\.\d{1,4})?$/, 'Cuota inválida')
  .refine((v) => Number(v) > 1, 'La cuota debe ser mayor que 1');

const id = z.string().min(1).max(64);

export const SelectionSchema = z.object({
  eventId: id,
  market: z.string().min(1).max(120),
  odds,
  isLive: z.boolean(),
});

export const ReserveRequestSchema = z.object({
  reserveId: id,
  playerId: id,
  currency: z.string().regex(/^[A-Z]{3}$/, 'Moneda ISO de 3 letras'),
  stake: positiveMoney,
  potentialPayout: positiveMoney,
  selections: z.array(SelectionSchema).min(1).max(30),
});

export const DebitRequestSchema = z.object({ reserveId: id });

export const SettleRequestSchema = z
  .object({
    reserveId: id,
    result: z.enum(['WON', 'LOST']),
    /** Monto total a pagar si la apuesta gana (incluye la devolución del stake). */
    payout: positiveMoney.optional(),
  })
  .refine((v) => (v.result === 'WON' ? v.payout !== undefined : v.payout === undefined), {
    message: 'payout es obligatorio si result=WON y no debe enviarse si result=LOST',
    path: ['payout'],
  });

export const CancelRequestSchema = z.object({ reserveId: id });

export type Selection = z.infer<typeof SelectionSchema>;
export type ReserveRequest = z.infer<typeof ReserveRequestSchema>;
export type DebitRequest = z.infer<typeof DebitRequestSchema>;
export type SettleRequest = z.infer<typeof SettleRequestSchema>;
export type CancelRequest = z.infer<typeof CancelRequestSchema>;

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export type BetState = 'RESERVED' | 'DEBITED' | 'SETTLED' | 'CANCELLED' | 'REJECTED';

export interface RiskSignal {
  code: string;
  /** Qué detectamos, en lenguaje de operador. */
  message: string;
  points: number;
  /** "player" = comportamiento acumulado; "bet" = característica de esta apuesta. */
  scope: 'player' | 'bet';
}

export interface RejectionReason {
  code: string;
  message: string;
}

export interface ReserveResponse {
  reserveId: string;
  decision: 'ACCEPTED' | 'REJECTED';
  riskLevel: RiskLevel;
  reasons: RejectionReason[];
  signals: RiskSignal[];
  balance: string;
  available: string;
  /** true si es un reintento y se devolvió la decisión ya guardada. */
  replayed: boolean;
}

export interface TransitionResponse {
  reserveId: string;
  /**
   * PENDING_DEBIT: el resultado llegó antes de que el cobro esté confirmado. Se guardó de forma
   * durable y se aplicará automáticamente cuando llegue el debit.
   */
  status: BetState | 'PENDING_DEBIT';
  /** null solo si el resultado llegó antes que la apuesta (no se conoce al jugador todavía). */
  balance: string | null;
  available: string | null;
  replayed: boolean;
}
