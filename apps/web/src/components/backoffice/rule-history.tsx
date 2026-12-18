import { Card, Empty } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { flatten } from '@/lib/rules';
import type { RuleChange } from '@/types/backoffice';

function RuleChangeItem({ h }: { h: RuleChange }) {
  const a = flatten(h.previous ?? {});
  const b = flatten(h.newConfig);
  const diffs = h.previous ? Object.keys(b).filter((k) => a[k] !== b[k]) : [];
  return (
    <li className="rounded-[8px] bg-foundation-800 p-3 text-xs">
      <div className="flex items-center justify-between">
        <b className="text-prize-500">v{h.version}</b>
        <span className="text-ink-400">{dateTime(h.changedAt)}</span>
      </div>
      <div className="mt-1 text-ink-200">
        {h.changedBy}
        {h.note && <span className="text-ink-300"> — {h.note}</span>}
      </div>
      {diffs.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[11px] text-ink-300">
          {diffs.slice(0, 8).map((k) => (
            <li key={k}>
              <code className="text-brand-300">{k}</code>: {String(a[k])} →{' '}
              <b className="text-ink-100">{String(b[k])}</b>
            </li>
          ))}
          {diffs.length > 8 && <li>… y {diffs.length - 8} más</li>}
        </ul>
      )}
    </li>
  );
}

export function RuleHistory({ history }: { history: RuleChange[] | null }) {
  return (
    <Card title="Historial de cambios" className="xl:sticky xl:top-[88px] xl:self-start">
      {!history ? (
        <Empty>Cargando…</Empty>
      ) : (
        <ul className="scroll-thin max-h-[75vh] space-y-3 overflow-y-auto pr-1">
          {history.map((h) => (
            <RuleChangeItem key={h.version} h={h} />
          ))}
        </ul>
      )}
    </Card>
  );
}
