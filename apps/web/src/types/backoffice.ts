import type { RiskSignal } from '@gannar/shared';

// Respuestas de lectura compartidas con la API (se definen en @gannar/shared).
export type {
  BackOfficeSummaryDto as Summary,
  BetExplainDto as BetExplain,
  DecisionDto as Decision,
  ExposureDto as ExposureResponse,
  PlayerDetailDto as PlayerDetail,
  PlayerRowDto as PlayerRow,
} from '@gannar/shared';
export type Signal = RiskSignal;

// Reglas y simulador: la web las edita como mapas genéricos, por eso se tipan aquí.
export interface RulesSnapshot {
  version: number;
  config: Record<string, unknown>;
}

export interface RuleChange {
  version: number;
  changedBy: string;
  note: string | null;
  previous: Record<string, unknown> | null;
  newConfig: Record<string, unknown>;
  changedAt: string;
}

export interface SimStatus {
  active: boolean;
  run: null | {
    id: number;
    params: { players: number; ratePerSecond: number; durationSeconds: number };
    stats: Record<string, number | Record<string, number>>;
    startedAt: string;
    endedAt: string | null;
    error: string | null;
  };
}

