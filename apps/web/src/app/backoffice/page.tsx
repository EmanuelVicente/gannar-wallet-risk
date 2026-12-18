'use client';

import { useEffect, useMemo, useState } from 'react';
import { Header } from '@/components/header';
import { Button, Card, DecisionBadge, Empty, ErrorNote, LevelBadge, SignalChips, Stat } from '@/components/ui';
import { api, ApiError, usePoll } from '@/lib/api';
import { dateTime, LEVEL_LABEL, money, num, REASON_TEXT, time } from '@/lib/format';

// ----------------------------------------------------------------------------- tipos

interface Signal {
  code: string;
  message: string;
  points: number;
  scope?: string;
}
interface Summary {
  players: number;
  requestsAnalyzed: number;
  accepted: number;
  rejected: number;
  totalBalance: string;
  totalReserved: string;
  playersByLevel: Record<string, number>;
  lastMinute: { decisions: number; rejected: number };
  topRejectionReasons: { code: string; n: number }[];
  rulesVersion: number;
}
interface PlayerRow {
  id: string;
  currency: string;
  balance: string;
  reserved: string;
  riskLevel: string;
  riskScore: number;
  signals: Signal[];
  requestsAnalyzed: number;
  accepted: number;
  rejected: number;
  settled: number;
  won: number;
  updatedAt: string;
}
interface PlayerDetail extends PlayerRow {
  velocity: { window: number; current: number; previous: number };
  settledStakeSum: string;
  settledPaidSum: string;
}
interface Decision {
  reserveId: string;
  playerId: string;
  decision: string;
  state: string;
  riskLevel: string;
  riskScore: number;
  stake: string;
  potentialPayout: string;
  selections: { eventId: string; market: string; odds: string; isLive: boolean }[];
  signals: Signal[];
  reasons: { code: string; message: string }[];
  rulesVersion: number;
  timings: Record<string, number>;
  createdAt: string;
}
interface BetExplain extends Decision {
  exposureShard: number | null;
  exposureAmount: string;
  settle: { result: string; payout: string | null } | null;
  timestamps: Record<string, string | null>;
  ledger: { type: string; balanceDelta: string; reservedDelta: string; at: string }[];
  pendingSettlement: { result: string; payout: string | null } | null;
}
interface RulesSnapshot {
  version: number;
  config: Record<string, unknown>;
}
interface RuleChange {
  version: number;
  changedBy: string;
  note: string | null;
  previous: Record<string, unknown> | null;
  newConfig: Record<string, unknown>;
  changedAt: string;
}
interface SimStatus {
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

type TabKey = 'resumen' | 'jugadores' | 'decisiones' | 'reglas' | 'exposicion';
const TABS: [TabKey, string][] = [
  ['resumen', 'Resumen'],
  ['jugadores', 'Jugadores'],
  ['decisiones', 'Decisiones'],
  ['reglas', 'Reglas e historial'],
  ['exposicion', 'Exposición'],
];

// ----------------------------------------------------------------------------- página

export default function BackOfficePage() {
  const [tab, setTab] = useState<TabKey>('resumen');
  const [operator, setOperator] = useState('operador');
  const [playerOpen, setPlayerOpen] = useState<string | null>(null);
  const [betOpen, setBetOpen] = useState<string | null>(null);

  useEffect(() => {
    setOperator(localStorage.getItem('gannar-operator') ?? 'operador');
  }, []);

  return (
    <>
      <Header
        active="backoffice"
        right={
          <div className="flex items-center gap-2">
            <label htmlFor="op" className="text-[11px] uppercase tracking-wide text-ink-400">
              Operador
            </label>
            <input
              id="op"
              value={operator}
              onChange={(e) => {
                setOperator(e.target.value);
                localStorage.setItem('gannar-operator', e.target.value);
              }}
              className="w-32 text-[13px]"
            />
          </div>
        }
      />
      <main className="mx-auto max-w-[1400px] space-y-5 px-5 py-6">
        <nav className="flex flex-wrap gap-1 border-b border-line">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-[13px] font-medium transition-colors ${
                tab === k ? 'border-brand-400 text-ink-50' : 'border-transparent text-ink-300 hover:text-ink-50'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === 'resumen' && <SummaryTab />}
        {tab === 'jugadores' && <PlayersTab onOpen={setPlayerOpen} />}
        {tab === 'decisiones' && <DecisionsTab onOpen={setBetOpen} />}
        {tab === 'reglas' && <RulesTab operator={operator} />}
        {tab === 'exposicion' && <ExposureTab />}
      </main>

      {playerOpen && <PlayerDrawer id={playerOpen} onClose={() => setPlayerOpen(null)} onOpenBet={setBetOpen} />}
      {betOpen && <BetModal reserveId={betOpen} onClose={() => setBetOpen(null)} />}
    </>
  );
}

// ----------------------------------------------------------------------------- resumen

function SummaryTab() {
  const { data: s, error } = usePoll(() => api<Summary>('/bo/summary'), 3000);
  if (error && !s) return <ErrorNote>{error}</ErrorNote>;
  if (!s) return <Empty>Cargando…</Empty>;
  const total = Object.values(s.playersByLevel).reduce((a, b) => a + b, 0) || 1;
  const rejectRate = s.requestsAnalyzed ? ((s.rejected / s.requestsAnalyzed) * 100).toFixed(1) : '0.0';
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Jugadores" value={num(s.players)} />
        <Stat label="Solicitudes analizadas" value={num(s.requestsAnalyzed)} />
        <Stat label="Aceptadas" value={num(s.accepted)} tone="go" />
        <Stat label="Rechazadas" value={num(s.rejected)} tone="danger" hint={`${rejectRate}% del total`} />
        <Stat label="Último minuto" value={num(s.lastMinute.decisions)} hint={`${num(s.lastMinute.rejected)} rechazadas`} />
        <Stat label="Reglas vigentes" value={`v${s.rulesVersion}`} tone="prize" />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Jugadores por nivel de riesgo">
          <div className="space-y-3">
            {(['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'] as const).map((l) => {
              const n = s.playersByLevel[l] ?? 0;
              const color = { LOW: 'bg-go-400', MEDIUM: 'bg-prize-500', HIGH: 'bg-sport-400', BLOCKED: 'bg-danger-500' }[l];
              return (
                <div key={l}>
                  <div className="mb-1 flex justify-between text-xs">
                    <LevelBadge level={l} />
                    <span className="tabular-nums text-ink-200">{n}</span>
                  </div>
                  <div className="h-2 rounded-full bg-foundation-800">
                    <div className={`h-2 rounded-full ${color}`} style={{ width: `${(n / total) * 100}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-3 text-xs">
            <div>
              <div className="text-ink-400">Saldo total simulado</div>
              <div className="font-semibold tabular-nums">{money(s.totalBalance)}</div>
            </div>
            <div>
              <div className="text-ink-400">Retenido por apuestas</div>
              <div className="font-semibold tabular-nums">{money(s.totalReserved)}</div>
            </div>
          </div>
        </Card>

        <Card title="Motivos de rechazo recientes">
          {s.topRejectionReasons.length === 0 ? (
            <Empty>Sin rechazos todavía</Empty>
          ) : (
            <ul className="space-y-2">
              {s.topRejectionReasons.map((r) => {
                const max = s.topRejectionReasons[0]!.n;
                return (
                  <li key={r.code}>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="text-ink-100">{REASON_TEXT[r.code] ?? r.code}</span>
                      <span className="tabular-nums text-ink-300">{r.n}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-foundation-800">
                      <div className="h-1.5 rounded-full bg-danger-300" style={{ width: `${(r.n / max) * 100}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      <SimulatorPanel />
    </div>
  );
}

function SimulatorPanel() {
  const { data, reload } = usePoll(() => api<SimStatus>('/bo/simulator'), 2000);
  const [players, setPlayers] = useState(60);
  const [rate, setRate] = useState(25);
  const [duration, setDuration] = useState(90);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const st = data?.run?.stats ?? {};
  const n = (k: string) => Number((st as Record<string, number>)[k] ?? 0);
  const lat = (st as { latencyMs?: { p99?: number } }).latencyMs;

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api('/bo/simulator/start', { method: 'POST', json: { players, ratePerSecond: rate, durationSeconds: duration } });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
      void reload();
    }
  };
  const stop = async () => {
    await api('/bo/simulator/stop', { method: 'POST', json: {} });
    void reload();
  };

  return (
    <Card
      title="Simulador de actividad"
      right={
        data?.active ? (
          <span className="flex items-center gap-2 text-xs text-go-350">
            <span className="h-2 w-2 animate-pulse rounded-full bg-go-350" /> En curso
          </span>
        ) : (
          <span className="text-xs text-ink-400">Detenido</span>
        )
      }
    >
      <div className="flex flex-wrap items-end gap-4">
        {[
          ['Jugadores', players, setPlayers, 5, 500],
          ['Apuestas por segundo', rate, setRate, 1, 150],
          ['Duración (s)', duration, setDuration, 5, 900],
        ].map(([label, value, set, min, max]) => (
          <label key={label as string} className="text-xs text-ink-300">
            <span className="mb-1 block">{label as string}</span>
            <input
              type="number"
              min={min as number}
              max={max as number}
              value={value as number}
              onChange={(e) => (set as (v: number) => void)(Number(e.target.value))}
              className="w-32"
            />
          </label>
        ))}
        <Button variant="go" disabled={busy || data?.active} onClick={() => void start()}>
          Iniciar simulación
        </Button>
        <Button variant="danger" disabled={!data?.active} onClick={() => void stop()}>
          Detener
        </Button>
      </div>
      <p className="mt-3 text-xs text-ink-400">
        Genera jugadores (casuales, apostadores fuertes, bots rápidos, jugadores con aciertos anómalos y apuestas riesgosas) y el mismo
        flujo reserve → debit → settle del proveedor, con reintentos, duplicados y liquidaciones antes del cobro.
      </p>
      {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
      {data?.run && (
        <div className="mt-4 grid grid-cols-2 gap-3 text-xs md:grid-cols-4 xl:grid-cols-8">
          {[
            ['Transcurrido', `${n('elapsedSeconds').toFixed(0)} s`],
            ['Intentos', num(n('betsAttempted'))],
            ['Aceptadas', num(n('accepted'))],
            ['Rechazadas', num(n('rejected'))],
            ['Reintentos', num(n('retries'))],
            ['Duplicados', num(n('duplicatesSent'))],
            ['Resultado antes del cobro', num(n('settlesBeforeDebit'))],
            ['p99 cliente', `${lat?.p99 ?? 0} ms`],
          ].map(([k, v]) => (
            <div key={k} className="rounded-[8px] bg-foundation-800 p-3">
              <div className="text-ink-400">{k}</div>
              <div className="text-base font-semibold tabular-nums">{v}</div>
            </div>
          ))}
        </div>
      )}
      {data?.run?.error && <div className="mt-3"><ErrorNote>{data.run.error}</ErrorNote></div>}
    </Card>
  );
}

// ----------------------------------------------------------------------------- jugadores

function PlayersTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [level, setLevel] = useState('');
  const [q, setQ] = useState('');
  const { data, error } = usePoll(
    () => api<{ total: number; items: PlayerRow[] }>(`/bo/players?limit=100${level ? `&level=${level}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    3000,
    [level, q],
  );
  return (
    <Card
      title={`Jugadores${data ? ` (${num(data.total)})` : ''}`}
      right={
        <div className="flex gap-2">
          <input placeholder="Buscar jugador…" value={q} onChange={(e) => setQ(e.target.value)} className="w-44 text-xs" />
          <select value={level} onChange={(e) => setLevel(e.target.value)} className="text-xs">
            <option value="">Todos los niveles</option>
            {Object.entries(LEVEL_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      }
    >
      {error && !data && <ErrorNote>{error}</ErrorNote>}
      {data && data.items.length === 0 && <Empty>No hay jugadores. Iniciá el simulador en la pestaña Resumen o apostá desde el front.</Empty>}
      {data && data.items.length > 0 && (
        <div className="scroll-thin overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-[13px]">
            <thead className="text-[11px] uppercase tracking-wide text-ink-400">
              <tr>
                <th className="py-2 pr-3">Jugador</th>
                <th className="pr-3">Nivel</th>
                <th className="pr-3 text-right">Puntaje</th>
                <th className="pr-3">Señales detectadas</th>
                <th className="pr-3 text-right">Analizadas</th>
                <th className="pr-3 text-right">Acept. / Rech.</th>
                <th className="pr-3 text-right">Saldo</th>
                <th className="text-right">Retenido</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id} onClick={() => onOpen(p.id)} className="cursor-pointer border-t border-line hover:bg-white/[0.03]">
                  <td className="py-2.5 pr-3 font-medium text-ink-100">{p.id}</td>
                  <td className="pr-3">
                    <LevelBadge level={p.riskLevel} />
                  </td>
                  <td className="pr-3 text-right tabular-nums">{p.riskScore}</td>
                  <td className="pr-3">
                    <SignalChips signals={p.signals} />
                  </td>
                  <td className="pr-3 text-right tabular-nums">{num(p.requestsAnalyzed)}</td>
                  <td className="pr-3 text-right tabular-nums">
                    <span className="text-go-350">{num(p.accepted)}</span> / <span className="text-danger-300">{num(p.rejected)}</span>
                  </td>
                  <td className="pr-3 text-right tabular-nums">{money(p.balance, p.currency)}</td>
                  <td className="text-right tabular-nums text-ink-300">{money(p.reserved, p.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function PlayerDrawer({ id, onClose, onOpenBet }: { id: string; onClose: () => void; onOpenBet: (id: string) => void }) {
  const { data: p } = usePoll(() => api<PlayerDetail>(`/bo/players/${encodeURIComponent(id)}`), 3000, [id]);
  const { data: decisions } = usePoll(() => api<Decision[]>(`/bo/players/${encodeURIComponent(id)}/decisions?limit=30`), 3000, [id]);
  const winRate = p && p.settled ? Math.round((p.won / p.settled) * 100) : null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60" onClick={onClose}>
      <aside className="scroll-thin h-full w-full max-w-[640px] overflow-y-auto border-l border-line bg-foundation-750 p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <div>
            <div className="text-xs uppercase tracking-wide text-ink-400">Jugador</div>
            <h2 className="text-xl font-semibold">{id}</h2>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cerrar ✕
          </Button>
        </div>
        {!p ? (
          <Empty>Cargando…</Empty>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Nivel" value={<LevelBadge level={p.riskLevel} />} hint={`Puntaje ${p.riskScore}`} />
              <Stat label="Saldo" value={money(p.balance, p.currency)} hint={`Retenido ${money(p.reserved, p.currency)}`} />
              <Stat label="Solicitudes analizadas" value={num(p.requestsAnalyzed)} hint={`${p.accepted} aceptadas · ${p.rejected} rechazadas`} />
            </div>
            <Card title="Por qué tiene este nivel">
              {p.signals.length === 0 ? (
                <p className="text-sm text-ink-300">No hay señales de comportamiento activas: nivel Bajo.</p>
              ) : (
                <ul className="space-y-2">
                  {p.signals.map((s) => (
                    <li key={s.code} className="flex items-start justify-between gap-3 rounded-[6px] bg-foundation-800 px-3 py-2">
                      <div>
                        <div className="text-xs font-semibold text-ink-100">{s.code}</div>
                        <div className="text-xs text-ink-300">{s.message}</div>
                      </div>
                      <b className="text-prize-500">+{s.points}</b>
                    </li>
                  ))}
                </ul>
              )}
              <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3 text-xs text-ink-300">
                <div>
                  Liquidadas: <b className="text-ink-100">{p.settled}</b> {winRate !== null && <>(acierto {winRate}%)</>}
                </div>
                <div>
                  Cobrado / apostado: <b className="text-ink-100">{money(p.settledPaidSum)}</b> / <b className="text-ink-100">{money(p.settledStakeSum)}</b>
                </div>
                <div>
                  Ventana actual: <b className="text-ink-100">{p.velocity.current}</b> · anterior: <b className="text-ink-100">{p.velocity.previous}</b>
                </div>
                <div>Última actividad: <b className="text-ink-100">{dateTime(p.updatedAt)}</b></div>
              </dl>
            </Card>
            <Card title="Decisiones recientes">
              <DecisionTable rows={decisions ?? []} onOpen={onOpenBet} compact />
            </Card>
          </div>
        )}
      </aside>
    </div>
  );
}

// ----------------------------------------------------------------------------- decisiones

function DecisionTable({ rows, onOpen, compact }: { rows: Decision[]; onOpen: (id: string) => void; compact?: boolean }) {
  if (!rows.length) return <Empty>Sin decisiones</Empty>;
  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead className="text-[11px] uppercase tracking-wide text-ink-400">
          <tr>
            <th className="py-2 pr-3">Hora</th>
            {!compact && <th className="pr-3">Jugador</th>}
            <th className="pr-3">Decisión</th>
            <th className="pr-3">Nivel</th>
            <th className="pr-3 text-right">Monto</th>
            <th>Motivo / señales</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.reserveId} onClick={() => onOpen(d.reserveId)} className="cursor-pointer border-t border-line hover:bg-white/[0.03]">
              <td className="py-2 pr-3 tabular-nums text-ink-300">{time(d.createdAt)}</td>
              {!compact && <td className="pr-3 font-medium text-ink-100">{d.playerId}</td>}
              <td className="pr-3">
                <DecisionBadge decision={d.decision} />
              </td>
              <td className="pr-3">
                <LevelBadge level={d.riskLevel} />
              </td>
              <td className="pr-3 text-right tabular-nums">{money(d.stake)}</td>
              <td className="text-xs text-ink-200">
                {d.reasons.length
                  ? d.reasons.map((r) => REASON_TEXT[r.code] ?? r.code).join(' · ')
                  : d.signals.length
                    ? d.signals.map((s) => s.code).join(', ')
                    : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DecisionsTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const [lookup, setLookup] = useState('');
  const { data, error } = usePoll(() => api<Decision[]>(`/bo/decisions?limit=60${filter ? `&decision=${filter}` : ''}`), 3000, [filter]);
  return (
    <Card
      title="Decisión por apuesta"
      right={
        <div className="flex gap-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (lookup.trim()) onOpen(lookup.trim());
            }}
          >
            <input placeholder="Buscar por reserveId…" value={lookup} onChange={(e) => setLookup(e.target.value)} className="w-48 text-xs" />
            <Button size="sm" variant="outline" type="submit">
              Explicar
            </Button>
          </form>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="text-xs">
            <option value="">Todas</option>
            <option value="REJECTED">Solo rechazadas</option>
            <option value="ACCEPTED">Solo aceptadas</option>
          </select>
        </div>
      }
    >
      {error && !data && <ErrorNote>{error}</ErrorNote>}
      <DecisionTable rows={data ?? []} onOpen={onOpen} />
    </Card>
  );
}

function BetModal({ reserveId, onClose }: { reserveId: string; onClose: () => void }) {
  const [b, setB] = useState<BetExplain | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<BetExplain>(`/bo/bets/${encodeURIComponent(reserveId)}`).then(setB, (e) => setErr((e as Error).message));
  }, [reserveId]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div className="scroll-thin max-h-[90vh] w-full max-w-[820px] overflow-y-auto rounded-gn border border-line bg-foundation-750 p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <div>
            <div className="text-xs uppercase tracking-wide text-ink-400">Explicación de la decisión</div>
            <h2 className="text-lg font-semibold">{reserveId}</h2>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cerrar ✕
          </Button>
        </div>
        {err && <ErrorNote>{err}</ErrorNote>}
        {!b && !err && <Empty>Cargando…</Empty>}
        {b && (
          <div className="space-y-4 text-[13px]">
            <div className="flex flex-wrap items-center gap-3">
              <DecisionBadge decision={b.decision} />
              <LevelBadge level={b.riskLevel} />
              <span className="text-ink-300">
                Jugador <b className="text-ink-100">{b.playerId}</b> · estado <b className="text-ink-100">{b.state}</b> · puntaje {b.riskScore} · reglas v{b.rulesVersion}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Monto" value={money(b.stake)} />
              <Stat label="Pago potencial" value={money(b.potentialPayout)} tone="prize" />
            </div>
            {b.reasons.length > 0 && (
              <Card title="Por qué se rechazó">
                <ul className="space-y-2">
                  {b.reasons.map((r) => (
                    <li key={r.code} className="rounded-[6px] border border-danger-500/30 bg-danger-500/10 px-3 py-2">
                      <div className="text-xs font-semibold text-danger-300">{REASON_TEXT[r.code] ?? r.code}</div>
                      <div className="text-xs text-ink-200">{r.message}</div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <Card title="Señales evaluadas">
              {b.signals.length === 0 ? (
                <p className="text-ink-300">Ninguna señal activa.</p>
              ) : (
                <ul className="space-y-2">
                  {b.signals.map((s) => (
                    <li key={s.code} className="flex items-start justify-between gap-3 rounded-[6px] bg-foundation-800 px-3 py-2">
                      <div>
                        <div className="text-xs font-semibold">
                          {s.code} <span className="font-normal text-ink-400">({s.scope === 'bet' ? 'de la apuesta' : 'del jugador'})</span>
                        </div>
                        <div className="text-xs text-ink-300">{s.message}</div>
                      </div>
                      <b className="text-prize-500">+{s.points}</b>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Selecciones">
              <ul className="space-y-1 text-xs">
                {b.selections.map((s) => (
                  <li key={s.eventId + s.market} className="flex justify-between">
                    <span>
                      {s.eventId} · {s.market} {s.isLive && <b className="text-danger-300">EN VIVO</b>}
                    </span>
                    <b className="tabular-nums text-sport-300">{s.odds}</b>
                  </li>
                ))}
              </ul>
            </Card>
            <div className="grid gap-4 md:grid-cols-2">
              <Card title="Movimientos de dinero">
                {b.ledger.length === 0 ? (
                  <p className="text-go-350">Sin movimientos: el saldo del jugador quedó intacto.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {b.ledger.map((l) => (
                      <li key={l.type} className="flex justify-between">
                        <span>
                          {l.type} · {time(l.at)}
                        </span>
                        <span className="tabular-nums">
                          saldo {l.balanceDelta} · retenido {l.reservedDelta}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {b.pendingSettlement && (
                  <p className="mt-2 text-xs text-prize-500">Resultado pendiente de aplicar: {b.pendingSettlement.result}</p>
                )}
              </Card>
              <Card title="Tiempo de la decisión (ms)">
                <ul className="space-y-1 text-xs">
                  {Object.entries(b.timings).map(([k, v]) => (
                    <li key={k} className="flex justify-between">
                      <span>{k.replace('Ms', '')}</span>
                      <span className="tabular-nums">{v}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-ink-400">El detalle completo por etapa (incluye commit y total) está en los logs: evt=reserve.</p>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------- reglas

type Spec = { path: string; label: string; hint?: string; bool?: boolean };
const SECTIONS: { title: string; hint: string; fields: Spec[] }[] = [
  {
    title: 'Exposición de la casa',
    hint: 'Pérdida potencial acumulada máxima por evento y mercado. Cada apuesta aceptada suma (pago potencial − monto).',
    fields: [{ path: 'exposureLimitPerMarket', label: 'Tope por evento y mercado' }],
  },
  {
    title: 'Señales de comportamiento (definen el nivel del jugador)',
    hint: 'Cada señal suma puntos al superar su umbral. El puntaje total determina el nivel.',
    fields: [
      { path: 'behavior.velocityWarn.threshold', label: 'Velocidad: umbral de alerta (apuestas/min)' },
      { path: 'behavior.velocityWarn.points', label: 'Velocidad: puntos de alerta' },
      { path: 'behavior.velocityHigh.threshold', label: 'Velocidad: umbral alto (apuestas/min)' },
      { path: 'behavior.velocityHigh.points', label: 'Velocidad: puntos alto' },
      { path: 'behavior.minSettledForHistory', label: 'Apuestas liquidadas mínimas para evaluar historial' },
      { path: 'behavior.winRateWarn.threshold', label: 'Tasa de acierto: umbral de alerta (0-1)' },
      { path: 'behavior.winRateWarn.points', label: 'Tasa de acierto: puntos de alerta' },
      { path: 'behavior.winRateHigh.threshold', label: 'Tasa de acierto: umbral alto (0-1)' },
      { path: 'behavior.winRateHigh.points', label: 'Tasa de acierto: puntos alto' },
      { path: 'behavior.profitRatioHigh.threshold', label: 'Rentabilidad (cobrado / apostado): umbral' },
      { path: 'behavior.profitRatioHigh.points', label: 'Rentabilidad: puntos' },
    ],
  },
  {
    title: 'Señales de la apuesta (escalan el nivel solo para esa apuesta)',
    hint: 'Describen la apuesta puntual, no el historial del jugador.',
    fields: [
      { path: 'bet.stakeSpike.threshold', label: 'Salto de monto: veces su promedio' },
      { path: 'bet.stakeSpike.points', label: 'Salto de monto: puntos' },
      { path: 'bet.stakeVsAvailable.threshold', label: 'Monto sobre saldo disponible (0-1)' },
      { path: 'bet.stakeVsAvailable.points', label: 'Monto sobre saldo: puntos' },
      { path: 'bet.liveOddsWarn.threshold', label: 'Cuota en vivo alta: umbral' },
      { path: 'bet.liveOddsWarn.points', label: 'Cuota en vivo alta: puntos' },
      { path: 'bet.parlayLegs.threshold', label: 'Combinada larga: selecciones' },
      { path: 'bet.parlayLegs.points', label: 'Combinada larga: puntos' },
      { path: 'bet.highPayout.threshold', label: 'Pago potencial alto: umbral' },
      { path: 'bet.highPayout.points', label: 'Pago potencial alto: puntos' },
    ],
  },
  {
    title: 'Umbrales de nivel (puntaje)',
    hint: 'Puntaje mínimo para pasar a cada nivel. Debe cumplirse medio < alto < bloqueado.',
    fields: [
      { path: 'levelThresholds.medium', label: 'Nivel Medio desde' },
      { path: 'levelThresholds.high', label: 'Nivel Alto desde' },
      { path: 'levelThresholds.blocked', label: 'Bloqueado desde' },
    ],
  },
  ...(['LOW', 'MEDIUM', 'HIGH'] as const).map((l) => ({
    title: `Límites del nivel ${LEVEL_LABEL[l]}`,
    hint: l === 'LOW' ? 'Más estrictos a mayor riesgo: Bajo ≥ Medio ≥ Alto.' : '',
    fields: [
      { path: `limits.${l}.maxStake`, label: 'Monto máximo' },
      { path: `limits.${l}.maxPayout`, label: 'Pago potencial máximo' },
      { path: `limits.${l}.maxSelections`, label: 'Selecciones máximas' },
      { path: `limits.${l}.maxLiveOdds`, label: 'Cuota máxima en vivo' },
      { path: `limits.${l}.allowLive`, label: 'Permite apuestas en vivo', bool: true },
    ],
  })),
];

const getPath = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o);
function setPath(o: Record<string, unknown>, path: string, v: unknown): Record<string, unknown> {
  const clone = structuredClone(o);
  const keys = path.split('.');
  let cur = clone as Record<string, unknown>;
  for (const k of keys.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  cur[keys.at(-1)!] = v;
  return clone;
}
function flatten(o: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else out[prefix] = o;
  return out;
}

function RulesTab({ operator }: { operator: string }) {
  const { data: rules, reload } = usePoll(() => api<RulesSnapshot>('/bo/rules'), 5000);
  const { data: history, reload: reloadHistory } = usePoll(() => api<RuleChange[]>('/bo/rules/history?limit=30'), 5000);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [baseVersion, setBaseVersion] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [issues, setIssues] = useState<string[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (rules && (draft === null || (baseVersion !== null && rules.version !== baseVersion && !dirty(draft, rules)))) {
      setDraft(rules.config);
      setBaseVersion(rules.version);
    }
  }, [rules]);

  function dirty(d: Record<string, unknown>, r: RulesSnapshot) {
    return JSON.stringify(d) !== JSON.stringify(r.config);
  }
  const changed = useMemo(() => {
    if (!draft || !rules) return [];
    const a = flatten(rules.config);
    const b = flatten(draft);
    return Object.keys(b).filter((k) => a[k] !== b[k]);
  }, [draft, rules]);

  const save = async () => {
    if (!draft || baseVersion === null) return;
    setSaving(true);
    setIssues([]);
    setSaved(null);
    try {
      const r = await api<RulesSnapshot>('/bo/rules', {
        method: 'PUT',
        json: { config: draft, note: note || undefined, expectedVersion: baseVersion },
        operator,
      });
      setSaved(`Reglas actualizadas a la versión ${r.version}. Ya se aplican a las nuevas solicitudes, sin desplegar.`);
      setNote('');
      setDraft(r.config);
      setBaseVersion(r.version);
      void reload();
      void reloadHistory();
    } catch (e) {
      if (e instanceof ApiError) {
        const body = e.body as { issues?: string[] } | undefined;
        setIssues(body?.issues ?? [e.message]);
      } else setIssues([(e as Error).message]);
    } finally {
      setSaving(false);
    }
  };

  if (!draft || !rules) return <Empty>Cargando reglas…</Empty>;
  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-gn border border-line bg-foundation-700 px-4 py-3">
          <div>
            <div className="text-sm font-semibold">
              Versión vigente <span className="text-prize-500">v{rules.version}</span>
            </div>
            <div className="text-xs text-ink-400">Los cambios se aplican a todas las instancias en segundos y quedan registrados con tu nombre.</div>
          </div>
          <div className="flex items-center gap-2">
            <input placeholder="Motivo del cambio (opcional)" value={note} onChange={(e) => setNote(e.target.value)} className="w-64 text-xs" />
            <Button variant="go" disabled={saving || changed.length === 0} onClick={() => void save()}>
              Guardar {changed.length > 0 && `(${changed.length})`}
            </Button>
            <Button variant="ghost" disabled={changed.length === 0} onClick={() => setDraft(rules.config)}>
              Descartar
            </Button>
          </div>
        </div>
        {saved && <div className="rounded-[6px] border border-go-400/30 bg-go-400/10 px-3 py-2 text-xs text-go-350">{saved}</div>}
        {issues.length > 0 && (
          <ErrorNote>
            <ul className="list-disc pl-4">
              {issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </ErrorNote>
        )}
        {SECTIONS.map((s) => (
          <Card key={s.title} title={s.title}>
            {s.hint && <p className="mb-3 text-xs text-ink-400">{s.hint}</p>}
            <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
              {s.fields.map((f) => {
                const v = getPath(draft, f.path);
                const orig = getPath(rules.config, f.path);
                const mod = v !== orig;
                return (
                  <label key={f.path} className="flex items-center justify-between gap-3 text-xs text-ink-200">
                    <span className={mod ? 'text-prize-500' : ''}>{f.label}</span>
                    {f.bool ? (
                      <input type="checkbox" checked={Boolean(v)} onChange={(e) => setDraft(setPath(draft, f.path, e.target.checked))} />
                    ) : (
                      <input
                        type="number"
                        step="any"
                        value={v as number}
                        onChange={(e) => setDraft(setPath(draft, f.path, e.target.value === '' ? 0 : Number(e.target.value)))}
                        className="w-28 text-right tabular-nums"
                      />
                    )}
                  </label>
                );
              })}
            </div>
          </Card>
        ))}
      </div>

      <Card title="Historial de cambios" className="xl:sticky xl:top-[88px] xl:self-start">
        {!history ? (
          <Empty>Cargando…</Empty>
        ) : (
          <ul className="scroll-thin max-h-[75vh] space-y-3 overflow-y-auto pr-1">
            {history.map((h) => {
              const a = flatten(h.previous ?? {});
              const b = flatten(h.newConfig);
              const diffs = h.previous ? Object.keys(b).filter((k) => a[k] !== b[k]) : [];
              return (
                <li key={h.version} className="rounded-[8px] bg-foundation-800 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <b className="text-prize-500">v{h.version}</b>
                    <span className="text-ink-400">{dateTime(h.changedAt)}</span>
                  </div>
                  <div className="mt-1 text-ink-200">
                    {h.changedBy}
                    {h.note && <span className="text-ink-300"> — {h.note}</span>}
                  </div>
                  {diffs.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-ink-300">
                      {diffs.slice(0, 8).map((k) => (
                        <li key={k}>
                          <code className="text-brand-300">{k}</code>: {String(a[k])} → <b className="text-ink-100">{String(b[k])}</b>
                        </li>
                      ))}
                      {diffs.length > 8 && <li>… y {diffs.length - 8} más</li>}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ----------------------------------------------------------------------------- exposición

function ExposureTab() {
  const { data } = usePoll(() => api<{ shards: number; items: { eventId: string; market: string; liability: string; shardsUsed: number }[] }>('/bo/exposure?limit=100'), 3000);
  const { data: rules } = usePoll(() => api<RulesSnapshot>('/bo/rules'), 10000);
  const limit = Number(getPath(rules?.config, 'exposureLimitPerMarket') ?? 0);
  return (
    <Card title="Exposición de la casa por evento y mercado" right={<span className="text-xs text-ink-400">Tope {money(limit)} · repartido en {data?.shards ?? '…'} filas</span>}>
      {!data || data.items.length === 0 ? (
        <Empty>No hay apuestas abiertas</Empty>
      ) : (
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase tracking-wide text-ink-400">
            <tr>
              <th className="py-2 pr-3">Evento</th>
              <th className="pr-3">Mercado</th>
              <th className="pr-3 text-right">Pérdida potencial</th>
              <th className="w-1/3">Uso del tope</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((e) => {
              const pct = limit ? Math.min(100, (Number(e.liability) / limit) * 100) : 0;
              return (
                <tr key={e.eventId + e.market} className="border-t border-line">
                  <td className="py-2.5 pr-3 font-medium">{e.eventId}</td>
                  <td className="pr-3 text-ink-200">{e.market}</td>
                  <td className="pr-3 text-right tabular-nums">{money(e.liability)}</td>
                  <td>
                    <div className="h-2 rounded-full bg-foundation-800">
                      <div className={`h-2 rounded-full ${pct > 85 ? 'bg-danger-500' : pct > 60 ? 'bg-prize-500' : 'bg-go-400'}`} style={{ width: `${pct}%` }} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}
