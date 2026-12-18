// Prueba de carga de la billetera (k6).
//
//   k6 run -e BASE_URLS=http://localhost:4101,http://localhost:4102 load/wallet.k6.js
//
// Qué reproduce (del enunciado):
//   - "bets":  ~1000 solicitudes/s del proveedor repartidas entre instancias, con el flujo completo
//              reserve -> debit -> settle (o cancel), reenvíos del mismo reserve, debit duplicado
//              y resultados que llegan ANTES del cobro.
//   - "hot":   varias solicitudes del mismo jugador en el mismo milisegundo (http.batch), incluyendo
//              el mismo reserveId repetido. Es el caso que rompe una billetera mal bloqueada.
//
// Al terminar, ejecutar load/verify.sql: cualquier saldo negativo, cobro doble o regla de riesgo
// rota hace fallar el script.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASES = (__ENV.BASE_URLS || 'http://localhost:4100').split(',');
const RUN = __ENV.RUN_ID || Date.now().toString(36);
const DURATION = __ENV.DURATION || '60s';
const BET_RATE = Number(__ENV.BET_RATE || 300); // iteraciones/s; cada una son ~3 solicitudes
const HOT_RATE = Number(__ENV.HOT_RATE || 15); // lotes/s de 6 solicitudes simultáneas
const PLAYERS = Number(__ENV.PLAYERS || 5000);
const HOT_PLAYERS = Number(__ENV.HOT_PLAYERS || 20);
// RETRIES>0 imita al proveedor: si no hay respuesta válida, reenvía el MISMO cuerpo. Es seguro
// únicamente porque la billetera es idempotente por reserveId.
const RETRIES = Number(__ENV.RETRIES || 0);
// Detrás del ALB de AWS, /events/all pertenece al front: la API se alcanza con API_PREFIX=/api.
const API_PREFIX = __ENV.API_PREFIX || '';

export const options = {
  discardResponseBodies: false,
  scenarios: {
    bets: {
      executor: 'constant-arrival-rate',
      rate: BET_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 300,
      maxVUs: 2000,
      exec: 'bet',
    },
    hot: {
      executor: 'constant-arrival-rate',
      rate: HOT_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 50,
      maxVUs: 400,
      exec: 'hotPlayer',
    },
  },
  thresholds: {
    // Criterio del enunciado: p99 < 300 ms. Se mide por operación y para todo en conjunto.
    'http_req_duration{op:reserve}': ['p(99)<300'],
    'http_req_duration{op:debit}': ['p(99)<300'],
    'http_req_duration{op:settle}': ['p(99)<300'],
    'http_req_duration{op:cancel}': ['p(99)<300'],
    http_req_duration: ['p(99)<300'],
    // Una respuesta que no sea 200 (5xx, timeouts) es un error del servicio, no una rechazada.
    server_errors: ['count==0'],
    // Un reintento del mismo reserve nunca puede devolver una decisión distinta.
    decision_changed: ['count==0'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const serverErrors = new Counter('server_errors');
const decisionChanged = new Counter('decision_changed');
const accepted = new Counter('bets_accepted');
const rejected = new Counter('bets_rejected');
const replays = new Counter('replays_detected');
const pending = new Counter('settle_before_debit');
const opLatency = new Trend('op_latency', true);
const retriedRequests = new Counter('retried_requests');

export function setup() {
  const base = BASES[0];
  const res = http.get(`${base}${API_PREFIX}/events/all`);
  if (res.status !== 200) throw new Error(`No se pudieron leer los eventos (${res.status})`);
  const outcomes = [];
  for (const ev of res.json()) {
    for (const m of ev.markets) {
      for (const o of m.outcomes) {
        outcomes.push({ eventId: ev.eventId, market: o.market, odds: o.odds, isLive: ev.isLive });
      }
    }
  }
  // ONE_MARKET=1: todo el tráfico apunta al mismo (evento, mercado). Es el peor caso para la fila de
  // exposición y sirve para comparar EXPOSURE_SHARDS=1 contra 8.
  if (__ENV.ONE_MARKET === '1') return { outcomes: [outcomes.find((o) => !o.isLive)] };
  return { outcomes };
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function toCents(s) {
  const [i, d = ''] = String(s).split('.');
  return Number(i) * 100 + Number((d + '00').slice(0, 2));
}
function fromCents(c) {
  const v = Math.round(c);
  return `${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`;
}

let seq = 0;
function newReserveId() {
  return `K6-${RUN}-${__VU}-${__ITER}-${seq++}`;
}

function buildReserve(data, playerId, stakeCents, legs, reserveId) {
  const selections = [];
  const seen = new Set();
  legs = Math.min(legs, data.outcomes.length);
  while (selections.length < legs) {
    const o = pick(data.outcomes);
    const key = `${o.eventId}|${o.market}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selections.push(o);
  }
  const product = selections.reduce((a, s) => a * Number(s.odds), 1);
  // El pago potencial se redondea hacia abajo; la API tolera 5 centavos o 0,5 %.
  const payout = Math.floor((stakeCents * product));
  return {
    reserveId,
    playerId,
    currency: 'USD',
    stake: fromCents(stakeCents),
    potentialPayout: fromCents(payout),
    selections,
  };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function call(base, op, path, body) {
  const payload = JSON.stringify(body);
  let res = http.post(`${base}${path}`, payload, { headers: JSON_HEADERS, tags: { op }, timeout: '2s' });
  for (let i = 0; i < RETRIES && res.status !== 200; i++) {
    retriedRequests.add(1);
    sleep(0.25);
    // Se reintenta contra otra instancia posible (en modo failover es siempre el balanceador).
    res = http.post(`${pick(BASES)}${path}`, payload, { headers: JSON_HEADERS, tags: { op }, timeout: '2s' });
  }
  record(res, op);
  return res;
}

function record(res, op) {
  opLatency.add(res.timings.duration, { op });
  if (res.status !== 200) serverErrors.add(1);
  check(res, { [`${op} 200`]: (r) => r.status === 200 });
}

export function bet(data) {
  const base = pick(BASES);
  const player = `K6-${RUN}-P${Math.floor(Math.random() * PLAYERS)}`;
  const stake = 100 + Math.floor(Math.random() * 400); // 1,00 a 5,00
  const legs = Math.random() < 0.8 ? 1 : 2;
  const body = buildReserve(data, player, stake, legs, newReserveId());

  const r = call(base, 'reserve', '/wallet/reserve', body);
  if (r.status !== 200) return;
  const decision = r.json('decision');
  if (decision === 'REJECTED') {
    rejected.add(1);
    return;
  }
  accepted.add(1);

  // 8 %: el proveedor reenvía el reserve tras recibir la respuesta.
  if (Math.random() < 0.08) {
    const again = call(base, 'reserve', '/wallet/reserve', body);
    if (again.status === 200) {
      if (again.json('decision') !== decision) decisionChanged.add(1);
      if (again.json('replayed') === true) replays.add(1);
    }
  }

  const won = Math.random() < 0.45;
  const settleBody = won
    ? { reserveId: body.reserveId, result: 'WON', payout: body.potentialPayout }
    : { reserveId: body.reserveId, result: 'LOST' };

  // 3 %: se anula en vez de cobrarse.
  if (Math.random() < 0.03) {
    call(base, 'cancel', '/wallet/cancel', { reserveId: body.reserveId });
    return;
  }

  // 5 %: el resultado llega antes del cobro.
  if (Math.random() < 0.05) {
    const s = call(base, 'settle', '/wallet/settle', settleBody);
    if (s.status === 200 && s.json('status') === 'PENDING_DEBIT') pending.add(1);
    call(base, 'debit', '/wallet/debit', { reserveId: body.reserveId });
    return;
  }

  call(base, 'debit', '/wallet/debit', { reserveId: body.reserveId });
  // 6 %: debit duplicado en paralelo con el settle.
  if (Math.random() < 0.06) {
    const pair = http.batch([
      ['POST', `${base}/wallet/debit`, JSON.stringify({ reserveId: body.reserveId }), { headers: JSON_HEADERS, tags: { op: 'debit' }, timeout: '2s' }],
      ['POST', `${base}/wallet/settle`, JSON.stringify(settleBody), { headers: JSON_HEADERS, tags: { op: 'settle' }, timeout: '2s' }],
    ]);
    if (pair[0].status !== 200) call(base, 'debit', '/wallet/debit', { reserveId: body.reserveId });
    else record(pair[0], 'debit');
    if (pair[1].status !== 200) call(base, 'settle', '/wallet/settle', settleBody);
    else record(pair[1], 'settle');
    return;
  }
  call(base, 'settle', '/wallet/settle', settleBody);
}

// Varias solicitudes del mismo jugador en el mismo instante, repartidas entre instancias.
export function hotPlayer(data) {
  const player = `K6-${RUN}-HOT${Math.floor(Math.random() * HOT_PLAYERS)}`;
  const reqs = [];
  const bodies = [];
  for (let i = 0; i < 5; i++) {
    const body = buildReserve(data, player, 4000, 1, newReserveId()); // 40,00 cada una
    bodies.push(body);
    reqs.push(['POST', `${pick(BASES)}/wallet/reserve`, JSON.stringify(body), { headers: JSON_HEADERS, tags: { op: 'reserve' }, timeout: '2s' }]);
  }
  // Mismo reserveId repetido en el mismo lote.
  reqs.push(['POST', `${pick(BASES)}/wallet/reserve`, JSON.stringify(bodies[0]), { headers: JSON_HEADERS, tags: { op: 'reserve' }, timeout: '2s' }]);

  const results = http.batch(reqs);
  results.forEach((res, i) => {
    if (res.status !== 200) {
      // Reintento del mismo reserveId, como haría el proveedor.
      results[i] = call(pick(BASES), 'reserve', '/wallet/reserve', bodies[i === 5 ? 0 : i]);
    } else {
      record(res, 'reserve');
    }
  });

  if (results[0].status === 200 && results[5].status === 200 && results[0].json('decision') !== results[5].json('decision')) {
    decisionChanged.add(1);
  }

  // Cobra y liquida las aceptadas (perdidas) para que el saldo se libere.
  for (let i = 0; i < 5; i++) {
    if (results[i].status !== 200 || results[i].json('decision') !== 'ACCEPTED') {
      rejected.add(1);
      continue;
    }
    accepted.add(1);
    const base = pick(BASES);
    call(base, 'debit', '/wallet/debit', { reserveId: bodies[i].reserveId });
    call(base, 'settle', '/wallet/settle', { reserveId: bodies[i].reserveId, result: 'LOST' });
  }
}

export function handleSummary(data) {
  const out = __ENV.SUMMARY_FILE || 'load/results/last-summary.json';
  return {
    [out]: JSON.stringify(data, null, 2),
    stdout: textSummary(data),
  };
}

function textSummary(data) {
  const m = data.metrics;
  const fmt = (x) => (x === undefined ? '-' : x.toFixed(1));
  const line = (name, key) => {
    const t = m[key];
    if (!t) return '';
    const v = t.values;
    return `${name.padEnd(10)} avg=${fmt(v.avg)}  p50=${fmt(v.med)}  p95=${fmt(v['p(95)'])}  p99=${fmt(v['p(99)'])}  max=${fmt(v.max)} ms\n`;
  };
  let s = '\n=== Resultado ===\n';
  s += `solicitudes: ${m.http_reqs.values.count}  (${m.http_reqs.values.rate.toFixed(0)} req/s)\n`;
  s += line('todas', 'http_req_duration');
  for (const op of ['reserve', 'debit', 'settle', 'cancel']) s += line(op, `http_req_duration{op:${op}}`);
  const c = (k) => (m[k] ? m[k].values.count : 0);
  s += `aceptadas=${c('bets_accepted')} rechazadas=${c('bets_rejected')} replays=${c('replays_detected')} settle_antes_de_debit=${c('settle_before_debit')}\n`;
  s += `errores_de_servidor=${c('server_errors')} reintentos=${c('retried_requests')} decisiones_cambiadas=${c('decision_changed')}\n`;
  return s;
}
