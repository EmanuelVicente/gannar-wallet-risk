export type TabKey = 'resumen' | 'jugadores' | 'decisiones' | 'reglas' | 'exposicion';

export const TABS: [TabKey, string][] = [
  ['resumen', 'Resumen'],
  ['jugadores', 'Jugadores'],
  ['decisiones', 'Decisiones'],
  ['reglas', 'Reglas e historial'],
  ['exposicion', 'Exposición'],
];

export function TabsNav({ active, onChange }: { active: TabKey; onChange: (k: TabKey) => void }) {
  return (
    <nav className="flex flex-wrap gap-1 border-b border-line">
      {TABS.map(([k, label]) => (
        <button
          key={k}
          onClick={() => onChange(k)}
          className={`-mb-px border-b-2 px-4 py-2.5 text-[13px] font-medium transition-colors ${
            active === k ? 'border-brand-400 text-ink-50' : 'border-transparent text-ink-300 hover:text-ink-50'
          }`}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
