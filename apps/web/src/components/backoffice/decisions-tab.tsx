'use client';

import { useState } from 'react';
import { Button, Card, ErrorNote } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import type { Decision } from '@/types/backoffice';
import { DecisionTable } from './decision-table';

export function DecisionsTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const [lookup, setLookup] = useState('');
  const { data, error } = usePoll(() => api<Decision[]>(`/bo/decisions?limit=60${filter ? `&decision=${filter}` : ''}`), 3000, [filter]);
  return (
    <Card
      title="Decisión por apuesta"
      right={
        <div className="flex gap-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (lookup.trim()) onOpen(lookup.trim());
            }}
          >
            <input placeholder="Buscar por reserveId…" value={lookup} onChange={(e) => setLookup(e.target.value)} className="w-48 text-xs" />
            <Button size="sm" variant="outline" type="submit">
              Explicar
            </Button>
          </form>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="text-xs">
            <option value="">Todas</option>
            <option value="REJECTED">Solo rechazadas</option>
            <option value="ACCEPTED">Solo aceptadas</option>
          </select>
        </div>
      }
    >
      {error && !data && <ErrorNote>{error}</ErrorNote>}
      <DecisionTable rows={data ?? []} onOpen={onOpen} />
    </Card>
  );
}
