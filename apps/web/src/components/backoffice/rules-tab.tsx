'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, ErrorNote } from '@/components/ui';
import { api, ApiError, usePoll } from '@/lib/api';
import { flatten, SECTIONS, setPath } from '@/lib/rules';
import type { RuleChange, RulesSnapshot } from '@/types/backoffice';
import { RuleHistory } from './rule-history';
import { RuleSection } from './rule-section';

const isDirty = (draft: Record<string, unknown>, rules: RulesSnapshot) => JSON.stringify(draft) !== JSON.stringify(rules.config);

export function RulesTab({ operator }: { operator: string }) {
  const { data: rules, reload } = usePoll(() => api<RulesSnapshot>('/bo/rules'), 5000);
  const { data: history, reload: reloadHistory } = usePoll(() => api<RuleChange[]>('/bo/rules/history?limit=30'), 5000);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [baseVersion, setBaseVersion] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [issues, setIssues] = useState<string[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (rules && (draft === null || (baseVersion !== null && rules.version !== baseVersion && !isDirty(draft, rules)))) {
      setDraft(rules.config);
      setBaseVersion(rules.version);
    }
  }, [rules]);

  const changed = useMemo(() => {
    if (!draft || !rules) return [];
    const a = flatten(rules.config);
    const b = flatten(draft);
    return Object.keys(b).filter((k) => a[k] !== b[k]);
  }, [draft, rules]);

  const save = async () => {
    if (!draft || baseVersion === null) return;
    setSaving(true);
    setIssues([]);
    setSaved(null);
    try {
      const r = await api<RulesSnapshot>('/bo/rules', {
        method: 'PUT',
        json: { config: draft, note: note || undefined, expectedVersion: baseVersion },
        operator,
      });
      setSaved(`Reglas actualizadas a la versión ${r.version}. Ya se aplican a las nuevas solicitudes, sin desplegar.`);
      setNote('');
      setDraft(r.config);
      setBaseVersion(r.version);
      void reload();
      void reloadHistory();
    } catch (e) {
      if (e instanceof ApiError) {
        const body = e.body as { issues?: string[] } | undefined;
        setIssues(body?.issues ?? [e.message]);
      } else setIssues([(e as Error).message]);
    } finally {
      setSaving(false);
    }
  };

  if (!draft || !rules) return <Empty>Cargando reglas…</Empty>;

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-gn border border-line bg-foundation-700 px-4 py-3">
          <div>
            <div className="text-sm font-semibold">
              Versión vigente <span className="text-prize-500">v{rules.version}</span>
            </div>
            <div className="text-xs text-ink-400">Los cambios se aplican a todas las instancias en segundos y quedan registrados con tu nombre.</div>
          </div>
          <div className="flex items-center gap-2">
            <input placeholder="Motivo del cambio (opcional)" value={note} onChange={(e) => setNote(e.target.value)} className="w-64 text-xs" />
            <Button variant="go" disabled={saving || changed.length === 0} onClick={() => void save()}>
              Guardar {changed.length > 0 && `(${changed.length})`}
            </Button>
            <Button variant="ghost" disabled={changed.length === 0} onClick={() => setDraft(rules.config)}>
              Descartar
            </Button>
          </div>
        </div>
        {saved && <div className="rounded-[6px] border border-go-400/30 bg-go-400/10 px-3 py-2 text-xs text-go-350">{saved}</div>}
        {issues.length > 0 && (
          <ErrorNote>
            <ul className="list-disc pl-4">
              {issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </ErrorNote>
        )}
        {SECTIONS.map((s) => (
          <RuleSection key={s.title} section={s} draft={draft} original={rules.config} onChange={(path, v) => setDraft(setPath(draft, path, v))} />
        ))}
      </div>

      <RuleHistory history={history} />
    </div>
  );
}
