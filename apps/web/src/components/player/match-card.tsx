import { Card } from '@/components/ui';
import type { Match, Outcome, Pick } from '@/types/player';

interface Props {
  match: Match;
  slip: Pick[];
  onToggle: (m: Match, group: string, o: Outcome) => void;
}

export function MatchCard({ match, slip, onToggle }: Props) {
  return (
    <Card
      title={
        <span className="flex items-center gap-3">
          <span className="text-base">
            {match.home} <span className="text-ink-400">vs</span> {match.away}
          </span>
          {match.isLive ? (
            <span className="rounded bg-danger-500 px-2 py-0.5 text-[10px] font-bold text-white">
              EN VIVO · 37&apos;
            </span>
          ) : (
            <span className="text-xs font-normal text-ink-400">
              Hoy {new Date(match.kickoff).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </span>
      }
      right={
        <span className="text-xs text-sport-300">
          {match.league} · {match.eventId}
        </span>
      }>
      <div className="space-y-5">
        {match.markets.map((mk) => (
          <div key={mk.name}>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-300">{mk.name}</div>
            <div className={`grid gap-2 ${mk.outcomes.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {mk.outcomes.map((o) => (
                <OddsButton
                  key={o.key}
                  outcome={o}
                  selected={slip.some((p) => p.eventId === match.eventId && p.market === o.market)}
                  onClick={() => onToggle(match, mk.name, o)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function OddsButton({ outcome, selected, onClick }: { outcome: Outcome; selected: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center justify-between rounded-[8px] border px-4 py-3 text-left transition-colors ${
        selected
          ? 'border-sport-400 bg-sport-400 text-foundation-900'
          : 'border-line bg-foundation-400 hover:border-brand-500/60 hover:bg-foundation-300'
      }`}>
      <span className="text-[13px] font-medium">{outcome.label}</span>
      <span className={`text-base font-bold tabular-nums ${selected ? '' : 'text-sport-300'}`}>{outcome.odds}</span>
    </button>
  );
}
