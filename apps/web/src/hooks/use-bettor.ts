'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReserveResponse, TransitionResponse } from '@gannar/shared';
import { api, ApiError, usePoll } from '@/lib/api';
import { computePayout } from '@/lib/format';
import type { Attempt, Match, MyBet, Outcome, Pick, PlayerInfo, ReserveBody } from '@/types/player';

const newId = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const loadBets = (playerId: string): MyBet[] => {
  try {
    return JSON.parse(localStorage.getItem(`gannar-bets-${playerId}`) ?? '[]');
  } catch {
    return [];
  }
};

/** Saldo del jugador; si todavía no existe, se da de alta (con saldo simulado) y se vuelve a leer. */
async function fetchPlayer(playerId: string): Promise<PlayerInfo> {
  const path = `/players/${encodeURIComponent(playerId)}`;
  try {
    return await api<PlayerInfo>(path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return api<PlayerInfo>(path, { method: 'PUT' });
    throw e;
  }
}

/** Estado y acciones del jugador: partidos, cupón, apuestas propias y llamadas a la billetera. */
export function useBettor() {
  const [playerId, setPlayerId] = useState('');
  const [draftId, setDraftId] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [active, setActive] = useState(0);
  const [slip, setSlip] = useState<Pick[]>([]);
  const [stake, setStake] = useState('20');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [bets, setBets] = useState<MyBet[]>([]);

  useEffect(() => {
    let id = localStorage.getItem('gannar-player');
    if (!id) {
      id = `P-${Math.floor(1000 + Math.random() * 9000)}`;
      localStorage.setItem('gannar-player', id);
    }
    setPlayerId(id);
    setDraftId(id);
    setBets(loadBets(id));
  }, []);

  const loadMatches = useCallback(async () => {
    try {
      setMatches(await api<Match[]>('/events/all'));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void loadMatches();
  }, [loadMatches]);

  const { data: player, reload: reloadPlayer } = usePoll<PlayerInfo | null>(
    () => (playerId ? fetchPlayer(playerId) : Promise.resolve(null)),
    3000,
    [playerId],
  );

  const persistBets = (next: MyBet[]) => {
    setBets(next);
    localStorage.setItem(`gannar-bets-${playerId}`, JSON.stringify(next.slice(0, 30)));
  };

  const switchPlayer = (id: string) => {
    const clean = id.trim();
    if (!clean) return;
    localStorage.setItem('gannar-player', clean);
    setPlayerId(clean);
    setAttempt(null);
    setBets(loadBets(clean));
  };

  const toggle = (m: Match, group: string, o: Outcome) => {
    setSlip((cur) => {
      const same = cur.find((p) => p.eventId === m.eventId && p.market === o.market);
      const without = cur.filter((p) => !(p.eventId === m.eventId && p.group === group));
      if (same) return without;
      return [
        ...without,
        { eventId: m.eventId, group, market: o.market, label: o.label, odds: o.odds, isLive: m.isLive, matchName: `${m.home} - ${m.away}` },
      ];
    });
  };
  const removePick = (p: Pick) => setSlip((c) => c.filter((x) => x !== p));

  const stakeNum = Number(stake);
  const validStake = Number.isFinite(stakeNum) && stakeNum > 0 && /^\d+(\.\d{1,2})?$/.test(stake);
  const totalOdds = useMemo(() => slip.reduce((a, p) => a * Number(p.odds), 1), [slip]);
  const payout = validStake && slip.length ? computePayout(stakeNum, slip.map((p) => p.odds)) : '0.00';

  /** Ejecuta una acción contra la API manejando busy, error y recarga del saldo. */
  const run = async (action: () => Promise<void>, formatError: (e: unknown) => string = (e) => (e as Error).message) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusy(false);
      void reloadPlayer();
    }
  };

  const place = async () => {
    if (!validStake || !slip.length || !player) return;
    setError(null);
    const body: ReserveBody = {
      reserveId: newId('W'),
      playerId,
      currency: player.currency,
      stake: stakeNum.toFixed(2),
      potentialPayout: payout,
      selections: slip.map((p) => ({ eventId: p.eventId, market: p.market, odds: p.odds, isLive: p.isLive })),
    };
    const balanceBefore = player.available;
    await run(
      async () => {
        const response = await api<ReserveResponse>('/wallet/reserve', { method: 'POST', json: body });
        setAttempt({ body, response, balanceBefore, at: Date.now() });
        if (response.decision === 'ACCEPTED') {
          await api<TransitionResponse>('/wallet/debit', { method: 'POST', json: { reserveId: body.reserveId } });
          persistBets([{ reserveId: body.reserveId, stake: body.stake, payout: body.potentialPayout, picks: slip, state: 'DEBITED' }, ...bets]);
          setSlip([]);
        }
      },
      (e) => (e instanceof ApiError ? `${e.code}: ${e.message}` : (e as Error).message),
    );
  };

  /** El proveedor reenvía la MISMA solicitud: la respuesta es la ya guardada y no se mueve dinero. */
  const resend = async (times: number) => {
    if (!attempt) return;
    await run(async () => {
      const results = await Promise.all(
        Array.from({ length: times }, () => api<ReserveResponse>('/wallet/reserve', { method: 'POST', json: attempt.body })),
      );
      setAttempt({
        ...attempt,
        response: results[0]!,
        repeats: { total: times, replayed: results.filter((r) => r.replayed).length },
      });
    });
  };

  const settle = (b: MyBet, result: 'WON' | 'LOST') =>
    run(async () => {
      await api('/wallet/settle', {
        method: 'POST',
        json: result === 'WON' ? { reserveId: b.reserveId, result, payout: b.payout } : { reserveId: b.reserveId, result },
      });
      persistBets(bets.map((x) => (x.reserveId === b.reserveId ? { ...x, state: result, settledPayout: result === 'WON' ? b.payout : '0.00' } : x)));
    });

  const cancel = (b: MyBet) =>
    run(async () => {
      await api('/wallet/cancel', { method: 'POST', json: { reserveId: b.reserveId } });
      persistBets(bets.map((x) => (x.reserveId === b.reserveId ? { ...x, state: 'CANCELLED' } : x)));
    });

  return {
    player,
    draftId,
    setDraftId,
    switchPlayer,
    matches,
    active,
    setActive,
    loadMatches,
    slip,
    toggle,
    removePick,
    stake,
    setStake,
    validStake,
    totalOdds,
    payout,
    busy,
    error,
    attempt,
    bets,
    place,
    resend,
    settle,
    cancel,
  };
}
