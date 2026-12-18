'use client';

import { useState } from 'react';
import { Card, Empty, ErrorNote, LevelBadge, SignalChips } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import { LEVEL_LABEL, money, num } from '@/lib/format';
import type { PlayerRow } from '@/types/backoffice';

export function PlayersTab({ onOpen }: { onOpen: (id: string) => void }) {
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
