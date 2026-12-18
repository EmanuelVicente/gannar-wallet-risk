import { fromCents } from '@gannar/shared';

/**
 * Simulador de actividad. Hace de "proveedor de apuestas": llama a la billetera con el mismo
 * flujo reserve -> debit -> settle/cancel, y reproduce los comportamientos difíciles del enunciado:
 *   - ráfagas concurrentes, varias solicitudes del mismo jugador a la vez;
 *   - reintentos si no hay respuesta en 2 s, y reenvíos aun después de recibir respuesta;
 *   - liquidaciones que llegan antes de confirmarse el cobro;
 *   - ráfaga de decenas de miles de resultados al terminar un partido.
 */

// ---------------------------------------------------------------- utilidades

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Outcome {
  market: string;
  odds: string;
}
interface MatchDto {
  eventId: string;
  isLive: boolean;
  markets: { name: string; outcomes: Outcome[] }[];
}

export type ProfileName = 'casual' | 'highRoller' | 'bot' | 'sharp' | 'risky';

interface Profile {
  name: ProfileName;
  /** Participación en el tráfico total. */
  weight: number;
  /** Cuota de jugadores de este perfil sobre el total (los bots son pocos y muy activos). */
  playerShare: number;
  balance: string;
  stake: [number, number];
  legs: [number, number];
  liveBias: number;
  /** Probabilidad fija de ganar; si no está, se usa la implícita en las cuotas. */
  winProb?: number;
}

export const PROFILES: Profile[] = [
  { name: 'casual', weight: 0.55, playerShare: 0.6, balance: '1000.00', stake: [5, 60], legs: [1, 3], liveBias: 0.15 },
  { name: 'highRoller', weight: 0.1, playerShare: 0.1, balance: '5000.00', stake: [100, 450], legs: [1, 4], liveBias: 0.2 },
  { name: 'bot', weight: 0.18, playerShare: 0.08, balance: '800.00', stake: [5, 10], legs: [1, 1], liveBias: 0.5 },
  { name: 'sharp', weight: 0.1, playerShare: 0.1, balance: '3000.00', stake: [20, 120], legs: [1, 2], liveBias: 0.3, winProb: 0.88 },
  { name: 'risky', weight: 0.07, playerShare: 0.12, balance: '5000.00', stake: [300, 2000], legs: [3, 8], liveBias: 0.7 },
];

export interface SimOptions {
  baseUrl: string;
  players: number;
  /** Flujos de apuesta nuevos por segundo. */
  ratePerSecond: number;
  durationSeconds: number;
  /** Tiempo medio entre el cobro y el resultado. */
  resultDelayMs?: [number, number];
  /** Probabilidades de comportamiento adverso del proveedor. */
  duplicateAfterResponse?: number;
  settleBeforeDebit?: number;
  cancelRate?: number;
  maxInFlight?: number;
  requestTimeoutMs?: number;
  seed?: number;
  runId?: string;
}

export interface SimStats {
  startedAt: string;
  elapsedSeconds: number;
  playersCreated: number;
  betsAttempted: number;
  accepted: number;
  rejected: number;
  debits: number;
  settledWon: number;
  settledLost: number;
  cancels: number;
  settlesBeforeDebit: number;
  /** Reenvíos por falta de respuesta, error de red o 5xx. */
  retries: number;
  /** Duplicados enviados aun después de recibir respuesta. */
  duplicatesSent: number;
  conflicts409: number;
  errors: number;
  droppedByBackpressure: number;
  rejectionReasons: Record<string, number>;
  byProfile: Record<string, { attempted: number; accepted: number; rejected: number }>;
  latencyMs: { p50: number; p95: number; p99: number; max: number; samples: number };
}

interface HttpResult {
  status: number;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export class Simulation {
  private rng: () => number;
  private matches: MatchDto[] = [];
  private pools = new Map<ProfileName, string[]>();
  private counter = 0;
  private inflight = 0;
  private latencies: number[] = [];
  private startedMs = 0;
  readonly stats: SimStats;
  private readonly o: Required<Omit<SimOptions, 'seed' | 'runId'>> & { runId: string };

  constructor(opts: SimOptions) {
    this.rng = mulberry32(opts.seed ?? Date.now());
    this.o = {
      resultDelayMs: [800, 6000],
      duplicateAfterResponse: 0.04,
      settleBeforeDebit: 0.05,
      cancelRate: 0.03,
      maxInFlight: 400,
      requestTimeoutMs: 2000,
      runId: opts.runId ?? Date.now().toString(36),
      ...opts,
    };
    this.stats = {
      startedAt: new Date().toISOString(),
      elapsedSeconds: 0,
      playersCreated: 0,
      betsAttempted: 0,
      accepted: 0,
      rejected: 0,
      debits: 0,
      settledWon: 0,
      settledLost: 0,
      cancels: 0,
      settlesBeforeDebit: 0,
      retries: 0,
      duplicatesSent: 0,
      conflicts409: 0,
      errors: 0,
      droppedByBackpressure: 0,
      rejectionReasons: {},
      byProfile: {},
      latencyMs: { p50: 0, p95: 0, p99: 0, max: 0, samples: 0 },
    };
  }

  // ------------------------------------------------------------------- HTTP

  /** Hace lo que haría el proveedor: reenviar la MISMA solicitud si no hay respuesta en 2 s. */
  async call(method: 'GET' | 'POST', path: string, body?: unknown, maxAttempts = 4): Promise<HttpResult | null> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const t0 = performance.now();
      try {
        const res = await fetch(this.o.baseUrl + path, {
          method,
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.o.requestTimeoutMs),
        });
        const json = await res.json().catch(() => null);
        if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
        this.latencies.push(performance.now() - t0);
        if (this.latencies.length > 50_000) this.latencies.splice(0, 10_000);
        return { status: res.status, json };
      } catch {
        if (attempt < maxAttempts) {
          this.stats.retries++;
          await sleep(30 * attempt);
        }
      }
    }
    this.stats.errors++;
    return null;
  }

  // ---------------------------------------------------------------- jugadores

  private pick<T>(arr: T[]): T {
    return arr[Math.floor(this.rng() * arr.length)]!;
  }
  private between(min: number, max: number) {
    return min + this.rng() * (max - min);
  }

  async createPlayers(): Promise<void> {
    const jobs: { id: string; profile: Profile }[] = [];
    for (const p of PROFILES) {
      const n = Math.max(p.name === 'casual' ? 3 : 2, Math.round(this.o.players * p.playerShare));
      const ids: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = `SIM-${p.name}-${String(i + 1).padStart(3, '0')}`;
        ids.push(id);
        jobs.push({ id, profile: p });
      }
      this.pools.set(p.name, ids);
    }
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const j = jobs[next++]!;
        const r = await this.call('POST', '/bo/players', { id: j.id, currency: 'USD', balance: j.profile.balance });
        if (r && r.status === 200) this.stats.playersCreated++;
      }
    };
    await Promise.all(Array.from({ length: 10 }, worker));
  }

  private async refreshMatches() {
    const r = await this.call('GET', '/events/all');
    if (r && r.status === 200 && Array.isArray(r.json) && r.json.length) this.matches = r.json as MatchDto[];
  }

  // ----------------------------------------------------------------- apuestas

  private buildBet(profile: Profile, playerId: string) {
    const legs = Math.round(this.between(profile.legs[0], profile.legs[1]));
    const used = new Set<string>();
    const selections: { eventId: string; market: string; odds: string; isLive: boolean }[] = [];
    let guard = 0;
    while (selections.length < legs && guard++ < 40) {
      const wantLive = this.rng() < profile.liveBias;
      const pool = this.matches.filter((m) => m.isLive === wantLive);
      const match = this.pick(pool.length ? pool : this.matches);
      const market = this.pick(match.markets);
      const outcome = this.pick(market.outcomes);
      const key = `${match.eventId}|${outcome.market}`;
      if (used.has(key)) continue;
      used.add(key);
      selections.push({ eventId: match.eventId, market: outcome.market, odds: outcome.odds, isLive: match.isLive });
    }
    const stakeCents = Math.round(this.between(profile.stake[0], profile.stake[1]) * 100);
    const product = selections.reduce((a, s) => a * Number(s.odds), 1);
    const payoutCents = Math.round(stakeCents * product);
    const reserveId = `SIM-${this.o.runId}-${(this.counter++).toString(36)}`;
    const winProb = profile.winProb ?? Math.min(0.95, (1 / product) * 0.93);
    return {
      body: {
        reserveId,
        playerId,
        currency: 'USD',
        stake: fromCents(stakeCents),
        potentialPayout: fromCents(payoutCents),
        selections,
      },
      winProb,
    };
  }

  private async betFlow(profile: Profile) {
    const playerId = this.pick(this.pools.get(profile.name)!);
    const { body, winProb } = this.buildBet(profile, playerId);
    const bp = (this.stats.byProfile[profile.name] ??= { attempted: 0, accepted: 0, rejected: 0 });
    this.stats.betsAttempted++;
    bp.attempted++;

    const res = await this.call('POST', '/wallet/reserve', body);
    if (!res || res.status !== 200) {
      if (res?.status === 409) this.stats.conflicts409++;
      return;
    }
    // El proveedor a veces reenvía la solicitud aunque ya recibió respuesta.
    if (this.rng() < this.o.duplicateAfterResponse) {
      this.stats.duplicatesSent++;
      void this.call('POST', '/wallet/reserve', body);
    }
    if (res.json.decision !== 'ACCEPTED') {
      this.stats.rejected++;
      bp.rejected++;
      for (const r of res.json.reasons ?? []) {
        this.stats.rejectionReasons[r.code] = (this.stats.rejectionReasons[r.code] ?? 0) + 1;
      }
      return;
    }
    this.stats.accepted++;
    bp.accepted++;

    const won = this.rng() < winProb;
    const settleBody = won
      ? { reserveId: body.reserveId, result: 'WON', payout: body.potentialPayout }
      : { reserveId: body.reserveId, result: 'LOST' };
    const [dMin, dMax] = this.o.resultDelayMs;

    const doDebit = async () => {
      const d = await this.call('POST', '/wallet/debit', { reserveId: body.reserveId });
      if (d?.status === 200) this.stats.debits++;
      if (this.rng() < this.o.duplicateAfterResponse) {
        this.stats.duplicatesSent++;
        void this.call('POST', '/wallet/debit', { reserveId: body.reserveId });
      }
    };
    const doSettle = async () => {
      const s = await this.call('POST', '/wallet/settle', settleBody);
      if (s?.status === 200) {
        if (s.json.status === 'SETTLED') {
          if (won) this.stats.settledWon++;
          else this.stats.settledLost++;
        }
      } else if (s?.status === 409) this.stats.conflicts409++;
      if (this.rng() < this.o.duplicateAfterResponse) {
        this.stats.duplicatesSent++;
        void this.call('POST', '/wallet/settle', settleBody);
      }
    };

    if (this.rng() < this.o.settleBeforeDebit) {
      // Resultado fuera de orden: la liquidación llega antes que el cobro.
      this.stats.settlesBeforeDebit++;
      await Promise.all([doSettle(), doDebit()]);
      return;
    }
    await doDebit();
    await sleep(this.between(dMin, dMax));
    if (this.rng() < this.o.cancelRate) {
      const c = await this.call('POST', '/wallet/cancel', { reserveId: body.reserveId });
      if (c?.status === 200) this.stats.cancels++;
      return;
    }
    await doSettle();
  }

  // --------------------------------------------------------------------- run

  private snapshot() {
    this.stats.elapsedSeconds = Math.round((Date.now() - this.startedMs) / 100) / 10;
    const arr = [...this.latencies].sort((a, b) => a - b);
    const q = (p: number) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))]! : 0);
    const r = (x: number) => Math.round(x * 10) / 10;
    this.stats.latencyMs = { p50: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(arr.at(-1) ?? 0), samples: arr.length };
    return this.stats;
  }

  async run(hooks: { onStats?: (s: SimStats) => void | Promise<void>; shouldStop?: () => boolean | Promise<boolean> } = {}) {
    this.startedMs = Date.now();
    this.stats.startedAt = new Date().toISOString();
    await this.createPlayers();
    await this.refreshMatches();
    if (!this.matches.length) throw new Error('No se pudieron obtener partidos de /events/all');

    const weights = PROFILES.map((p) => p.weight);
    const total = weights.reduce((a, b) => a + b, 0);
    const chooseProfile = () => {
      let x = this.rng() * total;
      for (const p of PROFILES) {
        x -= p.weight;
        if (x <= 0) return p;
      }
      return PROFILES[0]!;
    };

    const endAt = this.startedMs + this.o.durationSeconds * 1000;
    let lastTick = Date.now();
    let lastReport = 0;
    let lastMatches = Date.now();
    let due = 0;
    const running = new Set<Promise<void>>();
    let stopped = false;

    while (Date.now() < endAt && !stopped) {
      await sleep(25);
      const now = Date.now();
      due += ((now - lastTick) / 1000) * this.o.ratePerSecond;
      lastTick = now;
      while (due >= 1) {
        due -= 1;
        if (this.inflight >= this.o.maxInFlight) {
          this.stats.droppedByBackpressure++;
          continue;
        }
        this.inflight++;
        const p: Promise<void> = this.betFlow(chooseProfile())
          .catch(() => {
            this.stats.errors++;
          })
          .finally(() => {
            this.inflight--;
            running.delete(p);
          });
        running.add(p);
      }
      if (now - lastMatches > 10_000) {
        lastMatches = now;
        void this.refreshMatches();
      }
      if (now - lastReport > 1000) {
        lastReport = now;
        await hooks.onStats?.(this.snapshot());
        if (await hooks.shouldStop?.()) stopped = true;
      }
    }
    // Deja que terminen los flujos en curso (liquidaciones pendientes).
    const drainUntil = Date.now() + 20_000;
    while (running.size && Date.now() < drainUntil) {
      await sleep(200);
      if (Date.now() - lastReport > 1000) {
        lastReport = Date.now();
        await hooks.onStats?.(this.snapshot());
      }
    }
    const final = this.snapshot();
    await hooks.onStats?.(final);
    return final;
  }

  // ------------------------------------------------------------------- burst

  /**
   * Fin de partido: acumula `total` apuestas cobradas y luego dispara todos los resultados
   * en `durationSeconds`, mezclados, con duplicados y con algunos resultados antes que su cobro.
   */
  async burst(opts: { total: number; durationSeconds: number; concurrency: number }) {
    this.startedMs = Date.now();
    await this.refreshMatches();
    if (!this.matches.length) throw new Error('No se pudieron obtener partidos de /events/all');
    const playersNeeded = Math.ceil(opts.total / 8); // <10 apuestas por jugador: no dispara la señal de velocidad
    const casual = PROFILES[0]!;
    const ids = Array.from({ length: playersNeeded }, (_, i) => `SIM-burst-${this.o.runId}-${i}`);
    const profile: Profile = { ...casual, stake: [2, 8], legs: [1, 1], liveBias: 0 };
    const bets: { reserveId: string; payout: string; won: boolean; heldDebit: boolean }[] = [];

    const phaseA = async () => {
      let created = 0;
      const worker = async () => {
        while (created < opts.total) {
          created++;
          const { body, winProb } = this.buildBet(profile, ids[created % ids.length]!);
          this.stats.betsAttempted++;
          const r = await this.call('POST', '/wallet/reserve', body);
          if (r?.status !== 200 || r.json.decision !== 'ACCEPTED') {
            this.stats.rejected++;
            continue;
          }
          this.stats.accepted++;
          const held = this.rng() < 0.05;
          if (!held) {
            const d = await this.call('POST', '/wallet/debit', { reserveId: body.reserveId });
            if (d?.status === 200) this.stats.debits++;
          }
          bets.push({ reserveId: body.reserveId, payout: body.potentialPayout, won: this.rng() < winProb, heldDebit: held });
        }
      };
      await Promise.all(Array.from({ length: opts.concurrency }, worker));
    };
    await phaseA();

    // Fase B: todas las acciones mezcladas.
    type Action = () => Promise<void>;
    const actions: Action[] = [];
    const settle = (b: (typeof bets)[number]) => async () => {
      const body = b.won ? { reserveId: b.reserveId, result: 'WON', payout: b.payout } : { reserveId: b.reserveId, result: 'LOST' };
      const s = await this.call('POST', '/wallet/settle', body);
      if (s?.status === 200 && s.json.status === 'SETTLED') {
        if (b.won) this.stats.settledWon++;
        else this.stats.settledLost++;
      }
      if (b.heldDebit) this.stats.settlesBeforeDebit++;
      if (this.rng() < 0.1) {
        this.stats.duplicatesSent++;
        await this.call('POST', '/wallet/settle', body);
      }
    };
    for (const b of bets) {
      actions.push(settle(b));
      if (b.heldDebit) {
        actions.push(async () => {
          const d = await this.call('POST', '/wallet/debit', { reserveId: b.reserveId });
          if (d?.status === 200) this.stats.debits++;
        });
      }
    }
    for (let i = actions.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [actions[i], actions[j]] = [actions[j]!, actions[i]!];
    }
    const phaseBStart = Date.now();
    const intervalMs = (opts.durationSeconds * 1000) / actions.length;
    let idx = 0;
    const workerB = async () => {
      while (idx < actions.length) {
        const my = idx++;
        const wait = phaseBStart + my * intervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        await actions[my]!();
      }
    };
    await Promise.all(Array.from({ length: opts.concurrency }, workerB));
    const final = this.snapshot();
    return { stats: final, betsAccepted: bets.length, phaseBSeconds: (Date.now() - phaseBStart) / 1000 };
  }
}
