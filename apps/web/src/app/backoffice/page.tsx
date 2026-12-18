'use client';

import { useEffect, useState } from 'react';
import { BetModal } from '@/components/backoffice/bet-modal';
import { DecisionsTab } from '@/components/backoffice/decisions-tab';
import { ExposureTab } from '@/components/backoffice/exposure-tab';
import { OperatorField } from '@/components/backoffice/operator-field';
import { PlayerDrawer } from '@/components/backoffice/player-drawer';
import { PlayersTab } from '@/components/backoffice/players-tab';
import { RulesTab } from '@/components/backoffice/rules-tab';
import { SummaryTab } from '@/components/backoffice/summary-tab';
import { TabsNav, type TabKey } from '@/components/backoffice/tabs-nav';
import { Header } from '@/components/header';

export default function BackOfficePage() {
  const [tab, setTab] = useState<TabKey>('resumen');
  const [operator, setOperator] = useState('operador');
  const [playerOpen, setPlayerOpen] = useState<string | null>(null);
  const [betOpen, setBetOpen] = useState<string | null>(null);

  useEffect(() => {
    setOperator(localStorage.getItem('gannar-operator') ?? 'operador');
  }, []);

  const changeOperator = (v: string) => {
    setOperator(v);
    localStorage.setItem('gannar-operator', v);
  };

  return (
    <>
      <Header active="backoffice" right={<OperatorField value={operator} onChange={changeOperator} />} />
      <main className="mx-auto max-w-[1400px] space-y-5 px-5 py-6">
        <TabsNav active={tab} onChange={setTab} />

        {tab === 'resumen' && <SummaryTab />}
        {tab === 'jugadores' && <PlayersTab onOpen={setPlayerOpen} />}
        {tab === 'decisiones' && <DecisionsTab onOpen={setBetOpen} />}
        {tab === 'reglas' && <RulesTab operator={operator} />}
        {tab === 'exposicion' && <ExposureTab />}
      </main>

      {playerOpen && <PlayerDrawer id={playerOpen} onClose={() => setPlayerOpen(null)} onOpenBet={setBetOpen} />}
      {betOpen && <BetModal reserveId={betOpen} onClose={() => setBetOpen(null)} />}
    </>
  );
}
