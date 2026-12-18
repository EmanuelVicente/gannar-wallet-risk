import { Button, Card, Empty } from '@/components/ui';
import { money } from '@/lib/format';
import type { MyBet } from '@/types/player';

interface Props {
  bets: MyBet[];
  busy: boolean;
  onSettle: (b: MyBet, result: 'WON' | 'LOST') => void;
  onCancel: (b: MyBet) => void;
}

function StateBadge({ bet }: { bet: MyBet }) {
  const style =
    bet.state === 'WON' ? 'bg-prize-500/15 text-prize-500' : bet.state === 'LOST' ? 'bg-danger-500/15 text-danger-300' : 'bg-foundation-400 text-ink-300';
  const label = bet.state === 'WON' ? `Ganada +${money(bet.settledPayout)}` : bet.state === 'LOST' ? 'Perdida' : 'Anulada';
  return <span className={`rounded-full px-3 py-1 text-xs font-semibold ${style}`}>{label}</span>;
}

export function MyBets({ bets, busy, onSettle, onCancel }: Props) {
  return (
    <Card title="Mis apuestas" right={<span className="text-xs text-ink-400">{bets.length} en este navegador</span>}>
      {bets.length === 0 ? (
        <Empty>Todavía no apostaste. Elegí una cuota para armar el cupón.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {bets.slice(0, 8).map((b) => (
            <li key={b.reserveId} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-ink-100">{b.picks.map((p) => `${p.label} @${p.odds}`).join(' + ')}</div>
                <div className="text-xs text-ink-400">
                  {b.reserveId} · apostado {money(b.stake)} · pago potencial {money(b.payout)}
                </div>
              </div>
              {b.state === 'DEBITED' ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="go" disabled={busy} onClick={() => onSettle(b, 'WON')}>
                    Simular: ganó
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onSettle(b, 'LOST')}>
                    Simular: perdió
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onCancel(b)}>
                    Anular
                  </Button>
                </div>
              ) : (
                <StateBadge bet={b} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
