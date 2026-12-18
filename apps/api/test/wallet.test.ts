import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WalletError } from '../src/wallet/service';
import { assertConsistent, ledgerCount, player, reserveReq, reset, setup, uid, type Ctx } from './helpers';

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await reset(ctx.db);
});

describe('flujo básico reserve -> debit -> settle', () => {
  it('reserva retiene fondos sin tocar el balance; debit cobra; settle ganador paga', async () => {
    const req = reserveReq();
    const r = await ctx.wallet.reserve(req);
    expect(r.decision).toBe('ACCEPTED');
    expect(r.balance).toBe('1000.00');
    expect(r.available).toBe('980.00');

    const d = await ctx.wallet.debit(req.reserveId);
    expect(d.status).toBe('DEBITED');
    expect(d.balance).toBe('980.00');
    expect(d.available).toBe('980.00');

    const s = await ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '40.00' });
    expect(s.status).toBe('SETTLED');
    expect(s.balance).toBe('1020.00');
    await assertConsistent(ctx.db);
  });

  it('apuesta perdida no mueve dinero extra y libera exposición', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    const s = await ctx.wallet.settle({ reserveId: req.reserveId, result: 'LOST' });
    expect(s.balance).toBe('980.00');
    const exp = await ctx.db.query('SELECT coalesce(sum(liability),0)::text AS l FROM exposure');
    expect(exp.rows[0].l).toBe('0.00');
    await assertConsistent(ctx.db);
  });

  it('no paga más que el pago potencial', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    await expect(
      ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '40.01' }),
    ).rejects.toMatchObject({ status: 422, code: 'PAYOUT_ABOVE_POTENTIAL' });
    expect((await player(ctx.db, 'P-1')).balance).toBe('980.00');
  });
});

describe('rechazos dejan el saldo intacto', () => {
  it('monto sobre el límite del nivel', async () => {
    const req = reserveReq({ stake: '600.00', potentialPayout: '1200.00' });
    const r = await ctx.wallet.reserve(req);
    expect(r.decision).toBe('REJECTED');
    expect(r.reasons.map((x) => x.code)).toContain('STAKE_ABOVE_LIMIT');
    const p = await player(ctx.db, 'P-1');
    expect(p.balance).toBe('1000.00');
    expect(p.reserved).toBe('0.00');
    expect(await ledgerCount(ctx.db, 'RESERVE')).toBe(0);
    await assertConsistent(ctx.db);
  });

  it('fondos insuficientes', async () => {
    await ctx.wallet.reserve(reserveReq({ playerId: 'P-poor', stake: '10.00', potentialPayout: '20.00' }));
    const r = await ctx.wallet.reserve(
      reserveReq({ playerId: 'P-poor', stake: '495.00', potentialPayout: '990.00' }),
    );
    expect(r.decision).toBe('ACCEPTED'); // 990 disponibles >= 495
    // disponible = 495.00; 496.00 no entra
    const r2 = await ctx.wallet.reserve(
      reserveReq({ playerId: 'P-poor', stake: '496.00', potentialPayout: '992.00' }),
    );
    expect(r2.decision).toBe('REJECTED');
    expect(r2.reasons.map((x) => x.code)).toContain('INSUFFICIENT_FUNDS');
    expect((await player(ctx.db, 'P-poor')).reserved).toBe('505.00');
  });

  it('pago potencial que no coincide con monto x cuotas', async () => {
    const r = await ctx.wallet.reserve(reserveReq({ potentialPayout: '400.00' }));
    expect(r.decision).toBe('REJECTED');
    expect(r.reasons.map((x) => x.code)).toContain('PAYOUT_MISMATCH');
  });

  it('un rechazo repetido devuelve la misma decisión (no cambia de opinión)', async () => {
    const req = reserveReq({ stake: '600.00', potentialPayout: '1200.00' });
    const a = await ctx.wallet.reserve(req);
    const b = await ctx.wallet.reserve(req);
    expect(a.decision).toBe('REJECTED');
    expect(b.decision).toBe('REJECTED');
    expect(b.replayed).toBe(true);
    expect(b.reasons).toEqual(a.reasons);
  });

  it('no se puede cobrar una apuesta rechazada', async () => {
    const req = reserveReq({ stake: '600.00', potentialPayout: '1200.00' });
    await ctx.wallet.reserve(req);
    await expect(ctx.wallet.debit(req.reserveId)).rejects.toMatchObject({ status: 409, code: 'BET_REJECTED' });
  });
});

describe('reintentos no duplican movimientos de dinero', () => {
  it('50 reserve idénticos en paralelo -> una sola retención', async () => {
    const req = reserveReq();
    const results = await Promise.all(Array.from({ length: 50 }, () => ctx.wallet.reserve(req)));
    expect(new Set(results.map((r) => r.decision)).size).toBe(1);
    expect(results.filter((r) => !r.replayed).length).toBeLessThanOrEqual(1);
    expect(await ledgerCount(ctx.db, 'RESERVE')).toBe(1);
    expect((await player(ctx.db, 'P-1')).reserved).toBe('20.00');
    await assertConsistent(ctx.db);
  });

  it('50 debit idénticos en paralelo -> un solo cobro', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    const results = await Promise.all(Array.from({ length: 50 }, () => ctx.wallet.debit(req.reserveId)));
    expect(results.every((r) => r.status === 'DEBITED' && r.balance === '980.00')).toBe(true);
    expect(await ledgerCount(ctx.db, 'DEBIT')).toBe(1);
    await assertConsistent(ctx.db);
  });

  it('50 settle idénticos en paralelo -> un solo pago', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    const results = await Promise.all(
      Array.from({ length: 50 }, () => ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '40.00' })),
    );
    expect(results.every((r) => r.status === 'SETTLED' && r.balance === '1020.00')).toBe(true);
    expect(await ledgerCount(ctx.db, 'PAYOUT')).toBe(1);
    await assertConsistent(ctx.db);
  });

  it('settle repetido con otro resultado es un conflicto, no un segundo pago', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    await ctx.wallet.settle({ reserveId: req.reserveId, result: 'LOST' });
    await expect(
      ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '40.00' }),
    ).rejects.toMatchObject({ status: 409, code: 'SETTLE_CONFLICT' });
    expect((await player(ctx.db, 'P-1')).balance).toBe('980.00');
  });

  it('mismo reserveId con otro monto es un conflicto', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await expect(
      ctx.wallet.reserve({ ...req, stake: '30.00', potentialPayout: '60.00' }),
    ).rejects.toBeInstanceOf(WalletError);
  });

  it('cancel repetido en paralelo -> una sola devolución', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    await Promise.all(Array.from({ length: 30 }, () => ctx.wallet.cancel(req.reserveId)));
    expect((await player(ctx.db, 'P-1')).balance).toBe('1000.00');
    expect(await ledgerCount(ctx.db, 'REFUND')).toBe(1);
    await assertConsistent(ctx.db);
  });
});

describe('resultados fuera de orden', () => {
  it('settle antes del debit se guarda y se aplica al llegar el debit', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    const early = await ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '40.00' });
    expect(early.status).toBe('PENDING_DEBIT');
    expect((await player(ctx.db, 'P-1')).balance).toBe('1000.00');

    const d = await ctx.wallet.debit(req.reserveId);
    expect(d.status).toBe('SETTLED');
    expect(d.balance).toBe('1020.00');
    const pend = await ctx.db.query('SELECT count(*)::int AS n FROM pending_settlements');
    expect(pend.rows[0].n).toBe(0);
    await assertConsistent(ctx.db);
  });

  it('settle antes que la propia apuesta también se conserva', async () => {
    const req = reserveReq();
    const early = await ctx.wallet.settle({ reserveId: req.reserveId, result: 'LOST' });
    expect(early.status).toBe('PENDING_DEBIT');
    await ctx.wallet.reserve(req);
    const d = await ctx.wallet.debit(req.reserveId);
    expect(d.status).toBe('SETTLED');
    expect(d.balance).toBe('980.00');
    await assertConsistent(ctx.db);
  });

  it('settle temprano repetido en paralelo y debit en paralelo: se aplica una sola vez', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    const settle = { reserveId: req.reserveId, result: 'WON' as const, payout: '40.00' };
    await Promise.all([
      ...Array.from({ length: 10 }, () => ctx.wallet.settle(settle)),
      ...Array.from({ length: 10 }, () => ctx.wallet.debit(req.reserveId)),
      ...Array.from({ length: 10 }, () => ctx.wallet.settle(settle)),
    ]);
    const p = await player(ctx.db, 'P-1');
    expect(p.balance).toBe('1020.00');
    expect(await ledgerCount(ctx.db, 'PAYOUT')).toBe(1);
    expect(await ledgerCount(ctx.db, 'DEBIT')).toBe(1);
    await assertConsistent(ctx.db);
  });

  it('cancel libera la retención y la exposición', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    const c = await ctx.wallet.cancel(req.reserveId);
    expect(c.status).toBe('CANCELLED');
    expect(c.available).toBe('1000.00');
    await expect(ctx.wallet.debit(req.reserveId)).rejects.toMatchObject({ status: 409 });
    await assertConsistent(ctx.db);
  });

  it('no se puede anular una apuesta liquidada', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    await ctx.wallet.settle({ reserveId: req.reserveId, result: 'LOST' });
    await expect(ctx.wallet.cancel(req.reserveId)).rejects.toMatchObject({ status: 409, code: 'BET_SETTLED' });
  });
});

describe('concurrencia: el saldo nunca queda negativo y las reglas se respetan', () => {
  it('100 reservas simultáneas del mismo jugador con fondos para 20', async () => {
    const reqs = Array.from({ length: 100 }, () =>
      reserveReq({ playerId: 'P-race', stake: '50.00', potentialPayout: '100.00' }),
    );
    const results = await Promise.all(reqs.map((r) => ctx.wallet.reserve(r)));
    const accepted = results.filter((r) => r.decision === 'ACCEPTED').length;
    expect(accepted).toBeLessThanOrEqual(20);
    expect(accepted).toBeGreaterThan(0);
    const p = await player(ctx.db, 'P-race');
    expect(Number(p.reserved)).toBe(accepted * 50);
    expect(Number(p.reserved)).toBeLessThanOrEqual(Number(p.balance));
    await assertConsistent(ctx.db);
  });

  it('mezcla concurrente de operaciones sobre muchos jugadores mantiene el libro cuadrado', async () => {
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 40; i++) {
      const req = reserveReq({ playerId: `P-mix-${i % 5}`, stake: '10.00', potentialPayout: '20.00' });
      jobs.push(
        (async () => {
          const r = await ctx.wallet.reserve(req);
          if (r.decision !== 'ACCEPTED') return;
          const flow = i % 4;
          if (flow === 0) {
            await ctx.wallet.debit(req.reserveId);
            await ctx.wallet.settle({ reserveId: req.reserveId, result: 'WON', payout: '20.00' });
          } else if (flow === 1) {
            await ctx.wallet.settle({ reserveId: req.reserveId, result: 'LOST' });
            await Promise.all([ctx.wallet.debit(req.reserveId), ctx.wallet.debit(req.reserveId)]);
          } else if (flow === 2) {
            await ctx.wallet.debit(req.reserveId);
            await ctx.wallet.cancel(req.reserveId);
          } else {
            await ctx.wallet.cancel(req.reserveId);
          }
        })(),
      );
    }
    await Promise.all(jobs);
    await assertConsistent(ctx.db);
  });
});

describe('exposición de la casa por evento y mercado', () => {
  it('nunca supera el tope aunque lleguen en paralelo; el rechazo no toca el saldo', async () => {
    const base = ctx.rules.get().config;
    await ctx.rules.update(
      {
        ...base,
        exposureLimitPerMarket: 8_000,
        limits: {
          LOW: { ...base.limits.LOW, maxPayout: 1_000 },
          MEDIUM: { ...base.limits.MEDIUM, maxPayout: 1_000 },
          HIGH: { ...base.limits.HIGH, maxPayout: 1_000 },
        },
      },
      'test',
      'tope bajo para la prueba',
    );
    try {
      // Cada apuesta compromete 300 de pérdida potencial; tope 8.000 -> máximo 26 en total.
      const reqs = Array.from({ length: 60 }, (_, i) =>
        reserveReq({
          playerId: `P-exp-${i}`,
          stake: '100.00',
          potentialPayout: '400.00',
          selections: [{ eventId: 'E-BIG', market: 'Ganador del partido', odds: '4.00', isLive: false }],
        }),
      );
      const results = await Promise.all(reqs.map((r) => ctx.wallet.reserve(r)));
      const rejected = results.filter((r) => r.decision === 'REJECTED');
      expect(rejected.length).toBeGreaterThan(0);
      expect(rejected.every((r) => r.reasons.some((x) => x.code === 'EXPOSURE_LIMIT'))).toBe(true);
      const exp = await ctx.db.query(
        "SELECT sum(liability)::numeric AS total FROM exposure WHERE event_id = 'E-BIG'",
      );
      expect(Number(exp.rows[0].total)).toBeLessThanOrEqual(8_000);
      // los rechazados conservan su saldo completo
      for (const [i, r] of results.entries()) {
        if (r.decision === 'REJECTED') {
          const p = await player(ctx.db, `P-exp-${i}`);
          expect(p.balance).toBe('1000.00');
          expect(p.reserved).toBe('0.00');
        }
      }
      await assertConsistent(ctx.db);
    } finally {
      await ctx.rules.update(base, 'test', 'restaurar');
    }
  });

  it('apuesta combinada: si un mercado no cabe, no se reserva exposición en los demás', async () => {
    const base = ctx.rules.get().config;
    await ctx.rules.update(
      {
        ...base,
        exposureLimitPerMarket: 8_000,
        limits: {
          LOW: { ...base.limits.LOW, maxPayout: 1_000 },
          MEDIUM: { ...base.limits.MEDIUM, maxPayout: 1_000 },
          HIGH: { ...base.limits.HIGH, maxPayout: 1_000 },
        },
      },
      'test',
      'tope bajo',
    );
    try {
      // Se llena E-FULL en todos los shards con apuestas de un solo mercado.
      const fillers = Array.from({ length: 80 }, (_, i) =>
        reserveReq({
          playerId: `P-fill-${i}`,
          stake: '100.00',
          potentialPayout: '400.00',
          selections: [{ eventId: 'E-FULL', market: 'M', odds: '4.00', isLive: false }],
        }),
      );
      await Promise.all(fillers.map((r) => ctx.wallet.reserve(r)));
      // Combinada con un mercado lleno y otro libre: tiene que rechazarse por completo.
      let rejectedCombo = 0;
      for (let i = 0; i < 20; i++) {
        const r = await ctx.wallet.reserve(
          reserveReq({
            playerId: `P-combo-${i}`,
            stake: '10.00',
            potentialPayout: '160.00',
            selections: [
              { eventId: 'E-FULL', market: 'M', odds: '4.00', isLive: false },
              { eventId: 'E-FRESH', market: 'M', odds: '4.00', isLive: false },
            ],
          }),
        );
        if (r.decision === 'REJECTED') rejectedCombo++;
      }
      expect(rejectedCombo).toBe(20);
      const fresh = await ctx.db.query(
        "SELECT coalesce(sum(liability),0)::numeric AS t FROM exposure WHERE event_id = 'E-FRESH'",
      );
      expect(Number(fresh.rows[0].t)).toBe(0); // el rechazo deshizo la reserva parcial en E-FRESH
      await assertConsistent(ctx.db);
    } finally {
      await ctx.rules.update(base, 'test', 'restaurar');
    }
  });
});

describe('reglas editables sin desplegar', () => {
  it('un cambio de límites se aplica de inmediato y queda en el historial', async () => {
    const base = ctx.rules.get().config;
    const before = ctx.rules.get().version;
    const ok = await ctx.wallet.reserve(reserveReq({ playerId: 'P-rule', stake: '100.00', potentialPayout: '200.00' }));
    expect(ok.decision).toBe('ACCEPTED');

    const snap = await ctx.rules.update(
      {
        ...base,
        limits: {
          LOW: { ...base.limits.LOW, maxStake: 50 },
          MEDIUM: { ...base.limits.MEDIUM, maxStake: 50 },
          HIGH: base.limits.HIGH,
        },
      },
      'operador-1',
      'bajar monto máximo',
    );
    expect(snap.version).toBe(before + 1);
    try {
      const bad = await ctx.wallet.reserve(reserveReq({ playerId: 'P-rule', stake: '100.00', potentialPayout: '200.00' }));
      expect(bad.decision).toBe('REJECTED');
      expect(bad.reasons.map((r) => r.code)).toContain('STAKE_ABOVE_LIMIT');
      const row = await ctx.db.query('SELECT rules_version FROM bets WHERE reserve_id = $1', [bad.reserveId]);
      expect(row.rows[0].rules_version).toBe(snap.version);
    } finally {
      await ctx.rules.update(base, 'operador-1', 'restaurar');
    }
    const hist = await ctx.rules.history(3);
    expect(hist[1]!.changedBy).toBe('operador-1');
    expect(hist[1]!.note).toBe('bajar monto máximo');
    expect(hist[1]!.previous?.limits.LOW.maxStake).toBe(500);
    expect(hist[1]!.newConfig.limits.LOW.maxStake).toBe(50);
  });

  it('otra instancia se entera del cambio por LISTEN/NOTIFY sin reiniciar', async () => {
    const other = await setup(5);
    try {
      const base = ctx.rules.get().config;
      const v = (await ctx.rules.update({ ...base, levelThresholds: { ...base.levelThresholds, medium: 2 } }, 'op', 'otra instancia')).version;
      const deadline = Date.now() + 3000;
      while (other.rules.get().version !== v && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      expect(other.rules.get().version).toBe(v);
      expect(other.rules.get().config.levelThresholds.medium).toBe(2);
      await ctx.rules.update(base, 'op', 'restaurar');
    } finally {
      await other.close();
    }
  });

  it('rechaza configuraciones inválidas o incompatibles con los shards', async () => {
    const base = ctx.rules.get().config;
    await expect(
      ctx.rules.update({ ...base, exposureLimitPerMarket: 1_000 }, 'op', null),
    ).rejects.toThrow(/exposureLimitPerMarket/);
    await expect(
      ctx.rules.update({ ...base, levelThresholds: { medium: 5, high: 3, blocked: 10 } }, 'op', null),
    ).rejects.toThrow();
  });

  it('control de versión optimista evita pisar cambios de otro operador', async () => {
    const base = ctx.rules.get();
    await expect(ctx.rules.update(base.config, 'op', null, base.version - 1)).rejects.toThrow(/cambiaron/);
  });
});

describe('señales de riesgo y niveles', () => {
  it('un bot con ráfaga de solicitudes sube de nivel y termina restringido', async () => {
    const levels: string[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await ctx.wallet.reserve(
        reserveReq({ playerId: 'P-bot', stake: '5.00', potentialPayout: '10.00', reserveId: uid('bot') }),
      );
      levels.push(r.riskLevel);
    }
    expect(levels[0]).toBe('LOW');
    expect(levels.at(-1)).not.toBe('LOW');
    const p = await player(ctx.db, 'P-bot');
    expect(p.risk_level).not.toBe('LOW');
    const sig = JSON.stringify(p.risk_signals);
    expect(sig).toContain('VELOCITY');
  });

  it('las decisiones guardan señales, versión de reglas y tiempos para explicarlas', async () => {
    const req = reserveReq({
      stake: '50.00',
      potentialPayout: '1000.00',
      selections: [{ eventId: 'E-9', market: 'Más de 2.5 goles', odds: '20.00', isLive: true }],
    });
    const r = await ctx.wallet.reserve(req);
    const row = await ctx.db.query('SELECT * FROM bets WHERE reserve_id = $1', [req.reserveId]);
    expect(r.signals.map((s) => s.code)).toContain('LIVE_HIGH_ODDS');
    expect(row.rows[0].rules_version).toBeGreaterThan(0);
    expect(row.rows[0].timings.lockMs).toBeTypeOf('number');
  });
});

describe('unicidad por diseño', () => {
  it('la base se niega a duplicar un cobro aunque la lógica fallara', async () => {
    const req = reserveReq();
    await ctx.wallet.reserve(req);
    await ctx.wallet.debit(req.reserveId);
    await expect(
      ctx.db.query(
        `INSERT INTO ledger_entries (player_id, bet_id, type, balance_delta, reserved_delta)
         VALUES ('P-1', $1, 'DEBIT', -20, -20)`,
        [req.reserveId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('la base se niega a dejar saldo negativo', async () => {
    await ctx.wallet.reserve(reserveReq());
    await expect(ctx.db.query("UPDATE players SET balance = -1 WHERE id = 'P-1'")).rejects.toMatchObject({ code: '23514' });
    await expect(ctx.db.query("UPDATE players SET reserved = balance + 1 WHERE id = 'P-1'")).rejects.toMatchObject({ code: '23514' });
  });
});
