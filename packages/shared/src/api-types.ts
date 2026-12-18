import type { RejectionReason, RiskLevel, RiskSignal, Selection } from './schemas';

/**
 * Forma de las respuestas JSON de la API de lectura (jugador y back office).
 * La API las usa como tipo de retorno de sus mapeadores y la web las consume tal cual:
 * un cambio en un lado rompe la compilación del otro en vez de fallar en ejecución.
 * Los montos viajan como string decimal (nunca float).
 */

/** `GET|PUT /players/:id` */
export interface PlayerBalanceDto {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  available: string;
  riskLevel: RiskLevel;
}

/** Fila de jugador en el back office. */
export interface PlayerRowDto {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  riskLevel: RiskLevel;
  riskScore: number;
  signals: RiskSignal[];
  requestsAnalyzed: number;
  accepted: number;
  rejected: number;
  settled: number;
  won: number;
  updatedAt: string;
}

/** `GET /bo/players/:id` */
export interface PlayerDetailDto extends PlayerRowDto {
  velocity: { window: number; current: number; previous: number };
  settledStakeSum: string;
  settledPaidSum: string;
  acceptedStakeSum: string;
  createdAt: string;
}

export interface PlayerListDto {
  total: number;
  items: PlayerRowDto[];
}

/** Decisión de riesgo tomada para una apuesta. */
export interface DecisionDto {
  reserveId: string;
  playerId: string;
  decision: 'ACCEPTED' | 'REJECTED';
  state: string;
  riskLevel: RiskLevel;
  riskScore: number;
  stake: string;
  potentialPayout: string;
  selections: Selection[];
  signals: RiskSignal[];
  reasons: RejectionReason[];
  rulesVersion: number;
  timings: Record<string, number>;
  createdAt: string;
}

/** `GET /bo/bets/:reserveId` */
export interface BetExplainDto extends DecisionDto {
  exposureShard: number | null;
  exposureAmount: string;
  settle: { result: string; payout: string | null } | null;
  timestamps: Record<'created' | 'debited' | 'settled' | 'cancelled', string | null>;
  ledger: { type: string; balanceDelta: string; reservedDelta: string; at: string }[];
  pendingSettlement: { result: string; payout: string | null } | null;
}

/** `GET /bo/summary` */
export interface BackOfficeSummaryDto {
  players: number;
  requestsAnalyzed: number;
  accepted: number;
  rejected: number;
  totalBalance: string;
  totalReserved: string;
  playersByLevel: Record<RiskLevel, number>;
  lastMinute: { decisions: number; rejected: number };
  topRejectionReasons: { code: string; n: number }[];
  rulesVersion: number;
}

/** `GET /bo/exposure` */
export interface ExposureDto {
  shards: number;
  items: { eventId: string; market: string; liability: string; shardsUsed: number }[];
}
