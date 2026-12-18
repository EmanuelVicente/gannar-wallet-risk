import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { assertConsistent, reset, setup, uid, type Ctx } from './helpers';

let ctx: Ctx;
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup();
  const config = { ...loadConfig(), logLevel: 'silent', exposureShards: 8 };
  ({ app } = await buildApp({ config, db: ctx.db, rules: ctx.rules }));
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(async () => {
  await reset(ctx.db);
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

// Ejemplo del enunciado: dos selecciones, una en vivo. 20.00 x 2.30 x 4.00 = 184.00
const example = () => ({
  reserveId: uid('R'),
  playerId: 'P-1001',
  currency: 'USD',
  stake: '20.00',
  potentialPayout: '184.00',
  selections: [
    { eventId: 'E-55', market: 'Ganador del partido', odds: '2.30', isLive: false },
    { eventId: 'E-71', market: 'Más de 2.5 goles', odds: '4.00', isLive: true },
  ],
});

describe('API del proveedor', () => {
  it('ejemplo del enunciado: reserve -> debit -> settle', async () => {
    const body = example();
    const r = await post('/wallet/reserve', body);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ decision: 'ACCEPTED', riskLevel: 'LOW', balance: '1000.00', available: '980.00' });

    const d = await post('/wallet/debit', { reserveId: body.reserveId });
    expect(d.json()).toMatchObject({ status: 'DEBITED', balance: '980.00' });

    const s = await post('/wallet/settle', { reserveId: body.reserveId, result: 'WON', payout: '184.00' });
    expect(s.json()).toMatchObject({ status: 'SETTLED', balance: '1164.00' });
    await assertConsistent(ctx.db);
  });

  it('valida el formato y devuelve 400 con detalle', async () => {
    const bad = await post('/wallet/reserve', { ...example(), stake: '20.123' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('INVALID_REQUEST');
    const noPayout = await post('/wallet/settle', { reserveId: 'x', result: 'WON' });
    expect(noPayout.statusCode).toBe(400);
  });

  it('apuesta inexistente: 404; transición inválida: 409', async () => {
    expect((await post('/wallet/debit', { reserveId: 'nope' })).statusCode).toBe(404);
    const body = example();
    await post('/wallet/reserve', body);
    await post('/wallet/cancel', { reserveId: body.reserveId });
    expect((await post('/wallet/debit', { reserveId: body.reserveId })).statusCode).toBe(409);
  });

  it('un reintento devuelve la misma respuesta marcada como replayed', async () => {
    const body = example();
    const a = (await post('/wallet/reserve', body)).json();
    const b = (await post('/wallet/reserve', body)).json();
    expect(b).toMatchObject({ decision: a.decision, replayed: true });
  });

  it('ráfaga concurrente de solicitudes HTTP duplicadas no duplica el cobro', async () => {
    const body = example();
    const all = await Promise.all(Array.from({ length: 30 }, () => post('/wallet/reserve', body)));
    expect(all.every((r) => r.statusCode === 200)).toBe(true);
    await Promise.all(Array.from({ length: 30 }, () => post('/wallet/debit', { reserveId: body.reserveId })));
    const p = await app.inject({ method: 'GET', url: '/players/P-1001' });
    expect(p.json()).toMatchObject({ balance: '980.00', available: '980.00' });
    await assertConsistent(ctx.db);
  });
});

describe('jugadores', () => {
  it('GET es solo lectura: 404 si no existe y no lo crea', async () => {
    const res = await app.inject({ method: 'GET', url: '/players/P-NUEVO' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('PLAYER_NOT_FOUND');
    const n = await ctx.db.query('SELECT count(*)::int AS n FROM players');
    expect(n.rows[0].n).toBe(0);
  });

  it('PUT crea al jugador con saldo simulado y es idempotente (un solo depósito)', async () => {
    const first = await app.inject({ method: 'PUT', url: '/players/P-NUEVO' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ id: 'P-NUEVO', currency: 'USD', balance: '1000.00', available: '1000.00', riskLevel: 'LOW' });
    const again = await app.inject({ method: 'PUT', url: '/players/P-NUEVO' });
    expect(again.json()).toMatchObject({ balance: '1000.00' });
    const deposits = await ctx.db.query("SELECT count(*)::int AS n FROM ledger_entries WHERE type = 'DEPOSIT'");
    expect(deposits.rows[0].n).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/players/P-NUEVO' })).json()).toMatchObject({ balance: '1000.00' });
  });

  it('un jugador desconocido que apuesta se crea con su depósito inicial', async () => {
    await post('/wallet/reserve', example());
    const deposits = await ctx.db.query("SELECT count(*)::int AS n FROM ledger_entries WHERE type = 'DEPOSIT'");
    expect(deposits.rows[0].n).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/players/P-1001' })).statusCode).toBe(200);
  });

  it('la moneda inválida devuelve 400', async () => {
    expect((await app.inject({ method: 'PUT', url: '/players/P-X?currency=usd' })).statusCode).toBe(400);
  });
});

describe('back office', () => {
  it('explica una decisión concreta, el nivel de riesgo y el historial', async () => {
    const ok = example();
    await post('/wallet/reserve', ok);
    const bad = { ...example(), reserveId: uid('R'), stake: '900.00', potentialPayout: '8280.00' };
    const rej = (await post('/wallet/reserve', bad)).json();
    expect(rej.decision).toBe('REJECTED');

    const explain = (await app.inject({ method: 'GET', url: `/bo/bets/${bad.reserveId}` })).json();
    expect(explain.decision).toBe('REJECTED');
    expect(explain.reasons.map((r: { code: string }) => r.code)).toContain('STAKE_ABOVE_LIMIT');
    expect(explain.ledger).toEqual([]); // un rechazo no mueve dinero
    expect(explain.rulesVersion).toBeGreaterThan(0);

    const players = (await app.inject({ method: 'GET', url: '/bo/players' })).json();
    expect(players.total).toBe(1);
    expect(players.items[0]).toMatchObject({ id: 'P-1001', requestsAnalyzed: 2, accepted: 1, rejected: 1 });

    const decisions = (await app.inject({ method: 'GET', url: '/bo/players/P-1001/decisions?decision=REJECTED' })).json();
    expect(decisions).toHaveLength(1);

    const summary = (await app.inject({ method: 'GET', url: '/bo/summary' })).json();
    expect(summary.requestsAnalyzed).toBe(2);
    expect(summary.topRejectionReasons[0].code).toBeTypeOf('string');

    const exposure = (await app.inject({ method: 'GET', url: '/bo/exposure' })).json();
    expect(exposure.items.length).toBe(2);
  });

  it('el operador edita reglas por API y queda el historial', async () => {
    const current = (await app.inject({ method: 'GET', url: '/bo/rules' })).json();
    const next = structuredClone(current.config);
    next.behavior.velocityWarn.threshold = 12;
    const put = await app.inject({
      method: 'PUT',
      url: '/bo/rules',
      headers: { 'x-operator': 'ana' },
      payload: { config: next, note: 'subir umbral de velocidad', expectedVersion: current.version },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().version).toBe(current.version + 1);

    const hist = (await app.inject({ method: 'GET', url: '/bo/rules/history?limit=1' })).json();
    expect(hist[0]).toMatchObject({ changedBy: 'ana', note: 'subir umbral de velocidad' });

    const stale = await app.inject({
      method: 'PUT',
      url: '/bo/rules',
      payload: { config: current.config, expectedVersion: current.version },
    });
    expect(stale.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'PUT',
      url: '/bo/rules',
      payload: { config: { ...next, levelThresholds: { medium: 9, high: 3, blocked: 2 } } },
    });
    expect(invalid.statusCode).toBe(422);

    await app.inject({ method: 'PUT', url: '/bo/rules', payload: { config: current.config, note: 'restaurar' } });
  });
});

describe('eventos y salud', () => {
  it('genera un partido con cuotas y mercados', async () => {
    const m = (await app.inject({ method: 'GET', url: '/events?eventId=E-55' })).json();
    expect(m.eventId).toBe('E-55');
    expect(m.markets).toHaveLength(3);
    expect(Number(m.markets[0].outcomes[0].odds)).toBeGreaterThan(1);
  });

  it('health y metrics', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().commit).toBe('dev'); // sin GIT_SHA (ejecución local o pruebas)
    expect((await app.inject({ method: 'GET', url: '/api/health/live' })).json().commit).toBe('dev');
    await post('/wallet/reserve', example());
    const m = (await app.inject({ method: 'GET', url: '/metrics' })).json();
    expect(m.latencyMs['reserve.totalMs'].samples).toBeGreaterThan(0);
    expect(m.latencyMs['reserve.lockMs']).toBeDefined();
  });
});
