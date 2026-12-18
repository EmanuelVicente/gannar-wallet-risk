import { Button, Card, Empty, ErrorNote } from '@/components/ui';
import { money } from '@/lib/format';
import type { Pick } from '@/types/player';

const QUICK_STAKES = [10, 20, 50, 100, 500];

interface Props {
  slip: Pick[];
  stake: string;
  onStakeChange: (v: string) => void;
  validStake: boolean;
  totalOdds: number;
  payout: string;
  busy: boolean;
  canPlace: boolean;
  error: string | null;
  onRemove: (p: Pick) => void;
  onPlace: () => void;
}

export function BetSlip({ slip, stake, onStakeChange, validStake, totalOdds, payout, busy, canPlace, error, onRemove, onPlace }: Props) {
  return (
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
              <button className="text-ink-400 hover:text-danger-300" aria-label="Quitar" onClick={() => onRemove(p)}>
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
            onChange={(e) => onStakeChange(e.target.value)}
            className="w-full text-right text-base font-semibold tabular-nums"
          />
        </div>
        <div className="flex gap-1.5">
          {QUICK_STAKES.map((v) => (
            <button key={v} onClick={() => onStakeChange(String(v))} className="flex-1 rounded-[6px] bg-foundation-400 py-1 text-xs text-ink-200 hover:bg-foundation-300">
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
        <Button variant="go" size="lg" className="w-full" disabled={busy || !canPlace} onClick={onPlace}>
          {busy ? 'Enviando…' : 'Apostar'}
        </Button>
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </Card>
  );
}
