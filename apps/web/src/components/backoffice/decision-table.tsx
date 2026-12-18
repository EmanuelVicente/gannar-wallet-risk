import { DecisionBadge, Empty, LevelBadge } from '@/components/ui';
import { money, REASON_TEXT, time } from '@/lib/format';
import type { Decision } from '@/types/backoffice';

function summarize(d: Decision): string {
  if (d.reasons.length) return d.reasons.map((r) => REASON_TEXT[r.code] ?? r.code).join(' · ');
  if (d.signals.length) return d.signals.map((s) => s.code).join(', ');
  return '—';
}

export function DecisionTable({ rows, onOpen, compact }: { rows: Decision[]; onOpen: (id: string) => void; compact?: boolean }) {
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
              <td className="text-xs text-ink-200">{summarize(d)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
