'use client';

import { useState } from 'react';
import { Button, Card, ErrorNote } from '@/components/ui';
import { api, ApiError, usePoll } from '@/lib/api';
import { num } from '@/lib/format';
import type { SimStatus } from '@/types/backoffice';

export function SimulatorPanel() {
  const { data, reload } = usePoll(() => api<SimStatus>('/bo/simulator'), 2000);
  const [players, setPlayers] = useState(60);
  const [rate, setRate] = useState(25);
  const [duration, setDuration] = useState(90);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const st = data?.run?.stats ?? {};
  const n = (k: string) => Number((st as Record<string, number>)[k] ?? 0);
  const lat = (st as { latencyMs?: { p99?: number } }).latencyMs;

  const inputs: { label: string; value: number; set: (v: number) => void; min: number; max: number }[] = [
    { label: 'Jugadores', value: players, set: setPlayers, min: 5, max: 500 },
    { label: 'Apuestas por segundo', value: rate, set: setRate, min: 1, max: 150 },
    { label: 'Duración (s)', value: duration, set: setDuration, min: 5, max: 900 },
  ];

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api('/bo/simulator/start', { method: 'POST', json: { players, ratePerSecond: rate, durationSeconds: duration } });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
      void reload();
    }
  };
  const stop = async () => {
    await api('/bo/simulator/stop', { method: 'POST', json: {} });
    void reload();
  };

  const stats: [string, string][] = [
    ['Transcurrido', `${n('elapsedSeconds').toFixed(0)} s`],
    ['Intentos', num(n('betsAttempted'))],
    ['Aceptadas', num(n('accepted'))],
    ['Rechazadas', num(n('rejected'))],
    ['Reintentos', num(n('retries'))],
    ['Duplicados', num(n('duplicatesSent'))],
    ['Resultado antes del cobro', num(n('settlesBeforeDebit'))],
    ['p99 cliente', `${lat?.p99 ?? 0} ms`],
  ];

  return (
    <Card
      title="Simulador de actividad"
      right={
        data?.active ? (
          <span className="flex items-center gap-2 text-xs text-go-350">
            <span className="h-2 w-2 animate-pulse rounded-full bg-go-350" /> En curso
          </span>
        ) : (
          <span className="text-xs text-ink-400">Detenido</span>
        )
      }
    >
      <div className="flex flex-wrap items-end gap-4">
        {inputs.map(({ label, value, set, min, max }) => (
          <label key={label} className="text-xs text-ink-300">
            <span className="mb-1 block">{label}</span>
            <input type="number" min={min} max={max} value={value} onChange={(e) => set(Number(e.target.value))} className="w-32" />
          </label>
        ))}
        <Button variant="go" disabled={busy || data?.active} onClick={() => void start()}>
          Iniciar simulación
        </Button>
        <Button variant="danger" disabled={!data?.active} onClick={() => void stop()}>
          Detener
        </Button>
      </div>
      <p className="mt-3 text-xs text-ink-400">
        Genera jugadores (casuales, apostadores fuertes, bots rápidos, jugadores con aciertos anómalos y apuestas riesgosas) y el mismo
        flujo reserve → debit → settle del proveedor, con reintentos, duplicados y liquidaciones antes del cobro.
      </p>
      {err && (
        <div className="mt-3">
          <ErrorNote>{err}</ErrorNote>
        </div>
      )}
      {data?.run && (
        <div className="mt-4 grid grid-cols-2 gap-3 text-xs md:grid-cols-4 xl:grid-cols-8">
          {stats.map(([k, v]) => (
            <div key={k} className="rounded-[8px] bg-foundation-800 p-3">
              <div className="text-ink-400">{k}</div>
              <div className="text-base font-semibold tabular-nums">{v}</div>
            </div>
          ))}
        </div>
      )}
      {data?.run?.error && (
        <div className="mt-3">
          <ErrorNote>{data.run.error}</ErrorNote>
        </div>
      )}
    </Card>
  );
}
