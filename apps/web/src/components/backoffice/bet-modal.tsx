'use client';

import { useEffect, useState } from 'react';
import { Card, DecisionBadge, Empty, ErrorNote, LevelBadge, Modal, ReasonList, SignalList, Stat } from '@/components/ui';
import { api } from '@/lib/api';
import { money, time } from '@/lib/format';
import type { BetExplain } from '@/types/backoffice';

export function BetModal({ reserveId, onClose }: { reserveId: string; onClose: () => void }) {
  const [b, setB] = useState<BetExplain | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<BetExplain>(`/bo/bets/${encodeURIComponent(reserveId)}`).then(setB, (e) => setErr((e as Error).message));
  }, [reserveId]);

  return (
    <Modal eyebrow="Explicación de la decisión" title={reserveId} onClose={onClose}>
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
              <ReasonList reasons={b.reasons} />
            </Card>
          )}
          <Card title="Señales evaluadas">
            {b.signals.length === 0 ? <p className="text-ink-300">Ninguna señal activa.</p> : <SignalList signals={b.signals} showScope />}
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
              {b.pendingSettlement && <p className="mt-2 text-xs text-prize-500">Resultado pendiente de aplicar: {b.pendingSettlement.result}</p>}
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
    </Modal>
  );
}
