'use client';

import { Card, Drawer, Empty, LevelBadge, SignalList, Stat } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import { dateTime, money, num } from '@/lib/format';
import type { Decision, PlayerDetail } from '@/types/backoffice';
import { DecisionTable } from './decision-table';

export function PlayerDrawer({ id, onClose, onOpenBet }: { id: string; onClose: () => void; onOpenBet: (id: string) => void }) {
  const { data: p } = usePoll(() => api<PlayerDetail>(`/bo/players/${encodeURIComponent(id)}`), 3000, [id]);
  const { data: decisions } = usePoll(() => api<Decision[]>(`/bo/players/${encodeURIComponent(id)}/decisions?limit=30`), 3000, [id]);
  const winRate = p && p.settled ? Math.round((p.won / p.settled) * 100) : null;

  return (
    <Drawer eyebrow="Jugador" title={id} onClose={onClose}>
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
              <SignalList signals={p.signals} />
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
              <div>
                Última actividad: <b className="text-ink-100">{dateTime(p.updatedAt)}</b>
              </div>
            </dl>
          </Card>
          <Card title="Decisiones recientes">
            <DecisionTable rows={decisions ?? []} onOpen={onOpenBet} compact />
          </Card>
        </div>
      )}
    </Drawer>
  );
}
