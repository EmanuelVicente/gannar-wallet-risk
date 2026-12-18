export function OperatorField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="op" className="text-[11px] uppercase tracking-wide text-ink-400">
        Operador
      </label>
      <input id="op" value={value} onChange={(e) => onChange(e.target.value)} className="w-32 text-[13px]" />
    </div>
  );
}
