'use client';

import { Header } from '@/components/header';
import { BetSlip } from '@/components/player/bet-slip';
import { MatchCard } from '@/components/player/match-card';
import { MatchSelector } from '@/components/player/match-selector';
import { MyBets } from '@/components/player/my-bets';
import { PlayerControls } from '@/components/player/player-controls';
import { WalletResponse } from '@/components/player/wallet-response';
import { Empty } from '@/components/ui';
import { useBettor } from '@/hooks/use-bettor';

export default function PlayerPage() {
  const b = useBettor();
  const match = b.matches[b.active];

  return (
    <>
      <Header
        active="player"
        right={
          <PlayerControls
            draftId={b.draftId}
            onDraftChange={b.setDraftId}
            onSwitch={b.switchPlayer}
            player={b.player}
          />
        }
      />
      <main className="mx-auto grid max-w-[1400px] gap-5 px-5 py-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <MatchSelector
            matches={b.matches}
            active={b.active}
            onSelect={b.setActive}
            onRefresh={() => void b.loadMatches()}
          />
          {match ? <MatchCard match={match} slip={b.slip} onToggle={b.toggle} /> : <Empty>Cargando partidos…</Empty>}
          <MyBets
            bets={b.bets}
            busy={b.busy}
            onSettle={(bet, r) => void b.settle(bet, r)}
            onCancel={(bet) => void b.cancel(bet)}
          />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-[88px] lg:self-start">
          <BetSlip
            slip={b.slip}
            stake={b.stake}
            onStakeChange={b.setStake}
            validStake={b.validStake}
            totalOdds={b.totalOdds}
            payout={b.payout}
            busy={b.busy}
            canPlace={b.slip.length > 0 && b.validStake && !!b.player}
            error={b.error}
            onRemove={b.removePick}
            onPlace={() => void b.place()}
          />
          {b.attempt && <WalletResponse attempt={b.attempt} busy={b.busy} onResend={(n) => void b.resend(n)} />}
        </aside>
      </main>
    </>
  );
}
