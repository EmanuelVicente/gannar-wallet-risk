import type { PlayerBalanceDto, ReserveResponse } from '@gannar/shared';

export interface Outcome {
  key: string;
  label: string;
  market: string;
  odds: string;
}

export interface Match {
  eventId: string;
  league: string;
  home: string;
  away: string;
  isLive: boolean;
  kickoff: string;
  markets: { name: string; outcomes: Outcome[] }[];
}

export interface Pick {
  eventId: string;
  group: string; // nombre del mercado (una sola opción por mercado en el cupón)
  market: string;
  label: string;
  odds: string;
  isLive: boolean;
  matchName: string;
}

/** Saldo del jugador (`GET|PUT /players/:id`). */
export type PlayerInfo = PlayerBalanceDto;

export interface MyBet {
  reserveId: string;
  stake: string;
  payout: string;
  picks: Pick[];
  state: 'DEBITED' | 'WON' | 'LOST' | 'CANCELLED' | 'PENDING';
  settledPayout?: string;
}

export interface ReserveBody {
  reserveId: string;
  playerId: string;
  currency: string;
  stake: string;
  potentialPayout: string;
  selections: { eventId: string; market: string; odds: string; isLive: boolean }[];
}

export interface Attempt {
  body: ReserveBody;
  response: ReserveResponse;
  balanceBefore: string | null;
  at: number;
  repeats?: { total: number; replayed: number };
}
