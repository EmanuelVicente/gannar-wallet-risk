import { Button, LevelBadge } from '@/components/ui';
import { money } from '@/lib/format';
import type { PlayerInfo } from '@/types/player';

interface Props {
  draftId: string;
  onDraftChange: (v: string) => void;
  onSwitch: (id: string) => void;
  player: PlayerInfo | null;
}

/** Contenido del header en la vista del jugador: selector de jugador, saldo y nivel. */
export function PlayerControls({ draftId, onDraftChange, onSwitch, player }: Props) {
  return (
    <div className="flex items-center gap-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSwitch(draftId);
        }}
      >
        <label className="text-[11px] uppercase tracking-wide text-ink-400" htmlFor="pid">
          Jugador
        </label>
        <input id="pid" value={draftId} onChange={(e) => onDraftChange(e.target.value)} className="w-28 text-[13px]" />
        <Button variant="ghost" size="sm" type="submit">
          Cambiar
        </Button>
      </form>
      <div className="rounded-[8px] border border-line bg-foundation-400 px-4 py-1.5 text-right leading-tight">
        <div className="text-[10px] uppercase tracking-wide text-ink-400">Saldo · disponible</div>
        <div className="text-sm font-semibold tabular-nums">
          {money(player?.balance, player?.currency)} <span className="text-ink-400">·</span>{' '}
          <span className="text-go-350">{money(player?.available, player?.currency)}</span>
        </div>
      </div>
      {player && <LevelBadge level={player.riskLevel} />}
    </div>
  );
}
