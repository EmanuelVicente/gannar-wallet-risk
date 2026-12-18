'use client';

import { Card, Empty, ProgressBar } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import { money } from '@/lib/format';
import { getPath } from '@/lib/rules';
import type { ExposureResponse, RulesSnapshot } from '@/types/backoffice';

export function ExposureTab() {
  const { data } = usePoll(() => api<ExposureResponse>('/bo/exposure?limit=100'), 3000);
  const { data: rules } = usePoll(() => api<RulesSnapshot>('/bo/rules'), 10000);
  const limit = Number(getPath(rules?.config, 'exposureLimitPerMarket') ?? 0);

  return (
    <Card title="Exposición de la casa por evento y mercado" right={<span className="text-xs text-ink-400">Tope {money(limit)} · repartido en {data?.shards ?? '…'} filas</span>}>
      {!data || data.items.length === 0 ? (
        <Empty>No hay apuestas abiertas</Empty>
      ) : (
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase tracking-wide text-ink-400">
            <tr>
              <th className="py-2 pr-3">Evento</th>
              <th className="pr-3">Mercado</th>
              <th className="pr-3 text-right">Pérdida potencial</th>
              <th className="w-1/3">Uso del tope</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((e) => {
              const pct = limit ? Math.min(100, (Number(e.liability) / limit) * 100) : 0;
              return (
                <tr key={e.eventId + e.market} className="border-t border-line">
                  <td className="py-2.5 pr-3 font-medium">{e.eventId}</td>
                  <td className="pr-3 text-ink-200">{e.market}</td>
                  <td className="pr-3 text-right tabular-nums">{money(e.liability)}</td>
                  <td>
                    <ProgressBar pct={pct} barClass={pct > 85 ? 'bg-danger-500' : pct > 60 ? 'bg-prize-500' : 'bg-go-400'} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}
