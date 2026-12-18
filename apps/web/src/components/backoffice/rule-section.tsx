import { Card } from '@/components/ui';
import { getPath, type Section } from '@/lib/rules';

interface Props {
  section: Section;
  draft: Record<string, unknown>;
  original: Record<string, unknown>;
  onChange: (path: string, value: unknown) => void;
}

/** Grupo de parámetros editables; resalta los que difieren de la versión vigente. */
export function RuleSection({ section, draft, original, onChange }: Props) {
  return (
    <Card title={section.title}>
      {section.hint && <p className="mb-3 text-xs text-ink-400">{section.hint}</p>}
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
        {section.fields.map((f) => {
          const v = getPath(draft, f.path);
          const modified = v !== getPath(original, f.path);
          return (
            <label key={f.path} className="flex items-center justify-between gap-3 text-xs text-ink-200">
              <span className={modified ? 'text-prize-500' : ''}>{f.label}</span>
              {f.bool ? (
                <input type="checkbox" checked={Boolean(v)} onChange={(e) => onChange(f.path, e.target.checked)} />
              ) : (
                <input
                  type="number"
                  step="any"
                  value={v as number}
                  onChange={(e) => onChange(f.path, e.target.value === '' ? 0 : Number(e.target.value))}
                  className="w-28 text-right tabular-nums"
                />
              )}
            </label>
          );
        })}
      </div>
    </Card>
  );
}
