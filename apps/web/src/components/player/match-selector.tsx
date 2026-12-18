import { Button } from '@/components/ui';
import type { Match } from '@/types/player';

interface Props {
  matches: Match[];
  active: number;
  onSelect: (i: number) => void;
  onRefresh: () => void;
}

export function MatchSelector({ matches, active, onSelect, onRefresh }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {matches.map((m, i) => (
        <button
          key={m.eventId}
          onClick={() => onSelect(i)}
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
      <Button variant="outline" size="sm" className="ml-auto" onClick={onRefresh}>
        Actualizar cuotas
      </Button>
    </div>
  );
}
