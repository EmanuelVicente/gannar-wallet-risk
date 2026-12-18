import { Simulation, type SimStats } from './sim';

/**
 * Uso:
 *   npm run simulate -- --url http://localhost:4000 --players 50 --rate 30 --duration 60
 *   npm run simulate -- --url http://localhost:4000 --burst 20000 --burst-seconds 60 --concurrency 300
 */

function args(): Record<string, string> {
  const out: Record<string, string> = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    const k = a[i]!;
    if (!k.startsWith('--')) continue;
    const next = a[i + 1];
    if (next === undefined || next.startsWith('--')) out[k.slice(2)] = 'true';
    else {
      out[k.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const a = args();
const baseUrl = (a.url ?? process.env.API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const num = (k: string, d: number) => (a[k] !== undefined ? Number(a[k]) : d);

const line = (s: SimStats) =>
  `[${s.elapsedSeconds.toFixed(0).padStart(3)}s] intentos=${s.betsAttempted} ok=${s.accepted} rechazadas=${s.rejected} ` +
  `cobros=${s.debits} ganadas=${s.settledWon} perdidas=${s.settledLost} anuladas=${s.cancels} ` +
  `res.antes.cobro=${s.settlesBeforeDebit} reintentos=${s.retries} duplicados=${s.duplicatesSent} ` +
  `err=${s.errors} p99=${s.latencyMs.p99}ms`;

async function main() {
  if (a.burst) {
    const sim = new Simulation({
      baseUrl,
      players: 0,
      ratePerSecond: 0,
      durationSeconds: 0,
      seed: a.seed ? Number(a.seed) : undefined,
    });
    const total = num('burst', 20_000);
    console.log(`Fin de partido: ${total} apuestas cobradas y luego ${total} resultados en ${num('burst-seconds', 60)} s -> ${baseUrl}`);
    const timer = setInterval(() => console.log(line(sim.stats)), 2000);
    const res = await sim.burst({
      total,
      durationSeconds: num('burst-seconds', 60),
      concurrency: num('concurrency', 200),
    });
    clearInterval(timer);
    console.log(line(res.stats));
    console.log(JSON.stringify({ ...res.stats, betsAccepted: res.betsAccepted, phaseBSeconds: res.phaseBSeconds }, null, 2));
    return;
  }

  const sim = new Simulation({
    baseUrl,
    players: num('players', 50),
    ratePerSecond: num('rate', 30),
    durationSeconds: num('duration', 60),
    seed: a.seed ? Number(a.seed) : undefined,
  });
  console.log(`Simulando ${num('players', 50)} jugadores a ${num('rate', 30)} apuestas/s durante ${num('duration', 60)} s -> ${baseUrl}`);
  const final = await sim.run({ onStats: (s) => console.log(line(s)) });
  console.log(JSON.stringify(final, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
