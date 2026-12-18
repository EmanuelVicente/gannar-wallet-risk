/**
 * Métricas en memoria por instancia: latencia por etapa y contadores.
 * Sirven para responder "¿en qué se va el tiempo de una decisión?" sin depender de un APM.
 * En producción las mismas cifras salen en los logs (una línea JSON por decisión) y se
 * agregan en CloudWatch Logs Insights; ver README.
 */

const RING = 20_000;

class Ring {
  private buf = new Float64Array(RING);
  private n = 0;
  private i = 0;

  push(v: number) {
    this.buf[this.i] = v;
    this.i = (this.i + 1) % RING;
    if (this.n < RING) this.n += 1;
  }

  stats() {
    const arr = Array.from(this.buf.subarray(0, this.n)).sort((a, b) => a - b);
    const q = (p: number) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))]! : 0);
    const round = (x: number) => Math.round(x * 100) / 100;
    return {
      samples: arr.length,
      p50: round(q(0.5)),
      p95: round(q(0.95)),
      p99: round(q(0.99)),
      max: round(arr.length ? arr[arr.length - 1]! : 0),
    };
  }
}

export class Metrics {
  private stages = new Map<string, Ring>();
  private counters = new Map<string, number>();
  readonly startedAt = Date.now();

  observe(stage: string, ms: number) {
    let r = this.stages.get(stage);
    if (!r) {
      r = new Ring();
      this.stages.set(stage, r);
    }
    r.push(ms);
  }

  inc(name: string, by = 1) {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot() {
    const latencyMs: Record<string, ReturnType<Ring['stats']>> = {};
    for (const [k, v] of this.stages) latencyMs[k] = v.stats();
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      counters: Object.fromEntries(this.counters),
      latencyMs,
    };
  }
}
