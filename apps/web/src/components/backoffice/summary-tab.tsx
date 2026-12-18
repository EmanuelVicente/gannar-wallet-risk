'use client';

import { Card, Empty, ErrorNote, LevelBadge, ProgressBar, Stat } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import { money, num, REASON_TEXT } from '@/lib/format';
import type { Summary } from '@/types/backoffice';
import { SimulatorPanel } from './simulator-panel';

const LEVEL_BAR = { LOW: 'bg-go-400', MEDIUM: 'bg-prize-500', HIGH: 'bg-sport-400', BLOCKED: 'bg-danger-500' } as const;

export function SummaryTab() {
  const { data: s, error } = usePoll(() => api<Summary>('/bo/summary'), 3000);
  if (error && !s) return <ErrorNote>{error}</ErrorNote>;
  if (!s) return <Empty>Cargando…</Empty>;
  const total = Object.values(s.playersByLevel).reduce((a, b) => a + b, 0) || 1;
  const rejectRate = s.requestsAnalyzed ? ((s.rejected / s.requestsAnalyzed) * 100).toFixed(1) : '0.0';
  const maxReason = s.topRejectionReasons[0]?.n ?? 1;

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
              return (
                <div key={l}>
                  <div className="mb-1 flex justify-between text-xs">
                    <LevelBadge level={l} />
                    <span className="tabular-nums text-ink-200">{n}</span>
                  </div>
                  <ProgressBar pct={(n / total) * 100} barClass={LEVEL_BAR[l]} />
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
              {s.topRejectionReasons.map((r) => (
                <li key={r.code}>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-ink-100">{REASON_TEXT[r.code] ?? r.code}</span>
                    <span className="tabular-nums text-ink-300">{r.n}</span>
                  </div>
                  <ProgressBar pct={(r.n / maxReason) * 100} barClass="bg-danger-300" height="h-1.5" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <SimulatorPanel />
    </div>
  );
}
