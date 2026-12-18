'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReserveResponse, TransitionResponse } from '@gannar/shared';
import { Header } from '@/components/header';
import { Button, Card, DecisionBadge, Empty, ErrorNote, LevelBadge, SignalChips } from '@/components/ui';
import { api, ApiError, usePoll } from '@/lib/api';
import { computePayout, money, REASON_TEXT } from '@/lib/format';

interface Outcome {
  key: string;
  label: string;
  market: string;
  odds: string;
}
interface Match {
  eventId: string;
  league: string;
  home: string;
  away: string;
  isLive: boolean;
  kickoff: string;
  markets: { name: string; outcomes: Outcome[] }[];
}
interface Pick {
  eventId: string;
  group: string; // nombre del mercado (una sola opción por mercado en el cupón)
  market: string;
  label: string;
  odds: string;
  isLive: boolean;
  matchName: string;
}
interface PlayerInfo {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  available: string;
  riskLevel: string;
}
interface MyBet {
  reserveId: string;
  stake: string;
  payout: string;
  picks: Pick[];
  state: 'DEBITED' | 'WON' | 'LOST' | 'CANCELLED' | 'PENDING';
  settledPayout?: string;
}
interface Attempt {
  body: ReserveBody;
  response: ReserveResponse;
  balanceBefore: string | null;
  at: number;
  repeats?: { total: number; replayed: number };
}
interface ReserveBody {
  reserveId: string;
  playerId: string;
  currency: string;
  stake: string;
  potentialPayout: string;
  selections: { eventId: string; market: string; odds: string; isLive: boolean }[];
}

const newId = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

export default function PlayerPage() {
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
    try {
      setBets(JSON.parse(localStorage.getItem(`gannar-bets-${id}`) ?? '[]'));
    } catch {
      setBets([]);
    }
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
    () => (playerId ? api<PlayerInfo>(`/players/${encodeURIComponent(playerId)}`) : Promise.resolve(null)),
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
    try {
      setBets(JSON.parse(localStorage.getItem(`gannar-bets-${clean}`) ?? '[]'));
    } catch {
      setBets([]);
    }
  };

  const match = matches[active];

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

  const stakeNum = Number(stake);
  const validStake = Number.isFinite(stakeNum) && stakeNum > 0 && /^\d+(\.\d{1,2})?$/.test(stake);
  const totalOdds = useMemo(() => slip.reduce((a, p) => a * Number(p.odds), 1), [slip]);
  const payout = validStake && slip.length ? computePayout(stakeNum, slip.map((p) => p.odds)) : '0.00';

  const place = async () => {
    if (!validStake || !slip.length || !player) return;
    setBusy(true);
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
    try {
      const response = await api<ReserveResponse>('/wallet/reserve', { method: 'POST', json: body });
      setAttempt({ body, response, balanceBefore, at: Date.now() });
      if (response.decision === 'ACCEPTED') {
        await api<TransitionResponse>('/wallet/debit', { method: 'POST', json: { reserveId: body.reserveId } });
        persistBets([
          { reserveId: body.reserveId, stake: body.stake, payout: body.potentialPayout, picks: slip, state: 'DEBITED' },
          ...bets,
        ]);
        setSlip([]);
      }
    } catch (e) {
      setError(e instanceof ApiError ? `${e.code}: ${e.message}` : (e as Error).message);
    } finally {
      setBusy(false);
      void reloadPlayer();
    }
  };

  /** El proveedor reenvía la MISMA solicitud: la respuesta es la ya guardada y no se mueve dinero. */
  const resend = async (times: number) => {
    if (!attempt) return;
    setBusy(true);
    try {
      const results = await Promise.all(
        Array.from({ length: times }, () => api<ReserveResponse>('/wallet/reserve', { method: 'POST', json: attempt.body })),
      );
      setAttempt({
        ...attempt,
        response: results[0]!,
        repeats: { total: times, replayed: results.filter((r) => r.replayed).length },
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      void reloadPlayer();
    }
  };

  const settle = async (b: MyBet, result: 'WON' | 'LOST') => {
    setBusy(true);
    try {
      await api('/wallet/settle', {
        method: 'POST',
        json: result === 'WON' ? { reserveId: b.reserveId, result, payout: b.payout } : { reserveId: b.reserveId, result },
      });
      persistBets(bets.map((x) => (x.reserveId === b.reserveId ? { ...x, state: result, settledPayout: result === 'WON' ? b.payout : '0.00' } : x)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      void reloadPlayer();
    }
  };

  const cancel = async (b: MyBet) => {
    setBusy(true);
    try {
      await api('/wallet/cancel', { method: 'POST', json: { reserveId: b.reserveId } });
      persistBets(bets.map((x) => (x.reserveId === b.reserveId ? { ...x, state: 'CANCELLED' } : x)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      void reloadPlayer();
    }
  };

  const headerRight = (
    <div className="flex items-center gap-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          switchPlayer(draftId);
        }}
      >
        <label className="text-[11px] uppercase tracking-wide text-ink-400" htmlFor="pid">
          Jugador
        </label>
        <input id="pid" value={draftId} onChange={(e) => setDraftId(e.target.value)} className="w-28 text-[13px]" />
        <Button variant="ghost" size="sm" type="submit">
          Cambiar
        </Button>
      </form>
      <div className="rounded-[8px] border border-line bg-foundation-400 px-4 py-1.5 text-right leading-tight">
        <div className="text-[10px] uppercase tracking-wide text-ink-400">Saldo · disponible</div>
        <div className="text-sm font-semibold tabular-nums">
          {money(player?.balance, player?.currency)} <span className="text-ink-400">·</span>{' '}
          <span className="text-go-350">{money(player?.available, player?.currency)}</span>
        </div>
      </div>
      {player && <LevelBadge level={player.riskLevel} />}
    </div>
  );

  return (
    <>
      <Header active="player" right={headerRight} />
      <main className="mx-auto grid max-w-[1400px] gap-5 px-5 py-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {matches.map((m, i) => (
              <button
                key={m.eventId}
                onClick={() => setActive(i)}
                className={`rounded-[8px] border px-3 py-2 text-left text-xs transition-colors ${
                  i === active ? 'border-brand-500 bg-brand-500/15' : 'border-line bg-foundation-700 hover:bg-foundation-400'
                }`}
              >
                <div className="flex items-center gap-2 text-[10px] uppercase tracking-wide text-ink-400">
                  {m.isLive && <span className="rounded bg-danger-500 px-1.5 py-px text-[9px] font-bold text-white">EN VIVO</span>}
                  {m.league}
                </div>
                <div className="mt-0.5 font-semibold text-ink-100">
                  {m.home} - {m.away}
                </div>
              </button>
            ))}
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => void loadMatches()}>
              Actualizar cuotas
            </Button>
          </div>

          {match ? (
            <Card
              title={
                <span className="flex items-center gap-3">
                  <span className="text-base">
                    {match.home} <span className="text-ink-400">vs</span> {match.away}
                  </span>
                  {match.isLive ? (
                    <span className="rounded bg-danger-500 px-2 py-0.5 text-[10px] font-bold text-white">EN VIVO · 37&apos;</span>
                  ) : (
                    <span className="text-xs font-normal text-ink-400">
                      Hoy {new Date(match.kickoff).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                </span>
              }
              right={<span className="text-xs text-sport-300">{match.league} · {match.eventId}</span>}
            >
              <div className="space-y-5">
                {match.markets.map((mk) => (
                  <div key={mk.name}>
                    <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-300">{mk.name}</div>
                    <div className={`grid gap-2 ${mk.outcomes.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                      {mk.outcomes.map((o) => {
                        const on = slip.some((p) => p.eventId === match.eventId && p.market === o.market);
                        return (
                          <button
                            key={o.key}
                            onClick={() => toggle(match, mk.name, o)}
                            className={`flex items-center justify-between rounded-[8px] border px-4 py-3 text-left transition-colors ${
                              on
                                ? 'border-sport-400 bg-sport-400 text-foundation-900'
                                : 'border-line bg-foundation-400 hover:border-brand-500/60 hover:bg-foundation-300'
                            }`}
                          >
                            <span className="text-[13px] font-medium">{o.label}</span>
                            <span className={`text-base font-bold tabular-nums ${on ? '' : 'text-sport-300'}`}>{o.odds}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ) : (
            <Empty>Cargando partidos…</Empty>
          )}

          <Card title="Mis apuestas" right={<span className="text-xs text-ink-400">{bets.length} en este navegador</span>}>
            {bets.length === 0 ? (
              <Empty>Todavía no apostaste. Elegí una cuota para armar el cupón.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {bets.slice(0, 8).map((b) => (
                  <li key={b.reserveId} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-ink-100">
                        {b.picks.map((p) => `${p.label} @${p.odds}`).join(' + ')}
                      </div>
                      <div className="text-xs text-ink-400">
                        {b.reserveId} · apostado {money(b.stake)} · pago potencial {money(b.payout)}
                      </div>
                    </div>
                    {b.state === 'DEBITED' ? (
                      <div className="flex gap-2">
                        <Button size="sm" variant="go" disabled={busy} onClick={() => void settle(b, 'WON')}>
                          Simular: ganó
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void settle(b, 'LOST')}>
                          Simular: perdió
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel(b)}>
                          Anular
                        </Button>
                      </div>
                    ) : (
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${
                          b.state === 'WON'
                            ? 'bg-prize-500/15 text-prize-500'
                            : b.state === 'LOST'
                              ? 'bg-danger-500/15 text-danger-300'
                              : 'bg-foundation-400 text-ink-300'
                        }`}
                      >
                        {b.state === 'WON' ? `Ganada +${money(b.settledPayout)}` : b.state === 'LOST' ? 'Perdida' : 'Anulada'}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-[88px] lg:self-start">
          <Card title="Cupón de apuestas" right={<span className="text-xs text-ink-400">{slip.length} selección(es)</span>}>
            {slip.length === 0 ? (
              <Empty>Tocá una cuota para agregarla</Empty>
            ) : (
              <ul className="space-y-2">
                {slip.map((p) => (
                  <li key={p.eventId + p.market} className="flex items-start gap-2 rounded-[8px] bg-foundation-800 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] text-ink-400">
                        {p.matchName}
                        {p.isLive && <span className="ml-2 font-bold text-danger-300">EN VIVO</span>}
                      </div>
                      <div className="text-[13px] font-medium">{p.market}</div>
                    </div>
                    <div className="font-bold tabular-nums text-sport-300">{p.odds}</div>
                    <button className="text-ink-400 hover:text-danger-300" aria-label="Quitar" onClick={() => setSlip((c) => c.filter((x) => x !== p))}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-2">
                <label htmlFor="stake" className="text-xs text-ink-300">
                  Monto
                </label>
                <input
                  id="stake"
                  inputMode="decimal"
                  value={stake}
                  onChange={(e) => setStake(e.target.value)}
                  className="w-full text-right text-base font-semibold tabular-nums"
                />
              </div>
              <div className="flex gap-1.5">
                {[10, 20, 50, 100, 500].map((v) => (
                  <button
                    key={v}
                    onClick={() => setStake(String(v))}
                    className="flex-1 rounded-[6px] bg-foundation-400 py-1 text-xs text-ink-200 hover:bg-foundation-300"
                  >
                    {v}
                  </button>
                ))}
              </div>
              <dl className="space-y-1 text-[13px]">
                <div className="flex justify-between">
                  <dt className="text-ink-300">Cuota total</dt>
                  <dd className="font-semibold tabular-nums">{slip.length ? totalOdds.toFixed(2) : '—'}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-300">Pago potencial</dt>
                  <dd className="font-semibold tabular-nums text-prize-500">{slip.length && validStake ? money(payout) : '—'}</dd>
                </div>
              </dl>
              <Button variant="go" size="lg" className="w-full" disabled={busy || !slip.length || !validStake || !player} onClick={() => void place()}>
                {busy ? 'Enviando…' : 'Apostar'}
              </Button>
              {error && <ErrorNote>{error}</ErrorNote>}
            </div>
          </Card>

          {attempt && (
            <Card title="Respuesta de la billetera" right={<DecisionBadge decision={attempt.response.decision} />}>
              <div className="space-y-3 text-[13px]">
                <div className="flex items-center justify-between">
                  <span className="text-ink-300">Nivel de riesgo aplicado</span>
                  <LevelBadge level={attempt.response.riskLevel} />
                </div>
                {attempt.response.reasons.length > 0 && (
                  <ul className="space-y-1.5">
                    {attempt.response.reasons.map((r) => (
                      <li key={r.code} className="rounded-[6px] border border-danger-500/30 bg-danger-500/10 px-3 py-2">
                        <div className="text-xs font-semibold text-danger-300">{REASON_TEXT[r.code] ?? r.code}</div>
                        <div className="text-xs text-ink-200">{r.message}</div>
                      </li>
                    ))}
                  </ul>
                )}
                {attempt.response.signals.length > 0 && (
                  <div>
                    <div className="mb-1 text-xs text-ink-400">Señales detectadas</div>
                    <SignalChips signals={attempt.response.signals} />
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2 rounded-[8px] bg-foundation-800 p-3 text-xs">
                  <div>
                    <div className="text-ink-400">Disponible antes</div>
                    <div className="font-semibold tabular-nums">{money(attempt.balanceBefore)}</div>
                  </div>
                  <div>
                    <div className="text-ink-400">Disponible ahora</div>
                    <div className="font-semibold tabular-nums">{money(attempt.response.available)}</div>
                  </div>
                </div>
                {attempt.response.decision === 'REJECTED' && (
                  <p className="text-xs text-go-350">Rechazada: el saldo quedó intacto.</p>
                )}
                {attempt.repeats && (
                  <p className="rounded-[6px] bg-brand-500/10 px-3 py-2 text-xs text-brand-300">
                    Reenvié la misma solicitud {attempt.repeats.total} veces en paralelo: {attempt.repeats.replayed} respuestas fueron
                    reintentos reconocidos y el dinero se movió una sola vez.
                  </p>
                )}
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void resend(1)}>
                    Reenviar solicitud
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void resend(10)}>
                    Reenviar ×10 en paralelo
                  </Button>
                </div>
                <div className="text-[11px] text-ink-400">
                  reserveId {attempt.body.reserveId}
                  {attempt.response.replayed && ' · respuesta guardada (replayed)'}
                </div>
              </div>
            </Card>
          )}
        </aside>
      </main>
    </>
  );
}
