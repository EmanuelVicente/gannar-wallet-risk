import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import type { ReserveRequest } from '@gannar/shared';
import { createPool, type Db } from '../src/db';
import { Metrics } from '../src/metrics';
import { runMigrations } from '../src/migrate';
import { RulesStore } from '../src/modules/risk/rules-store';
import { WalletService } from '../src/modules/wallet/service';

export const SHARDS = 8;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

export interface Ctx {
  db: Db;
  rules: RulesStore;
  wallet: WalletService;
  url: string;
  close: () => Promise<void>;
}

export async function setup(poolSize = 40): Promise<Ctx> {
  const url = process.env.DATABASE_URL!;
  const db = createPool(url, poolSize);
  await runMigrations(db, path.resolve(process.cwd(), '../../db/migrations'));
  const rules = new RulesStore(db, url, SHARDS, 200, silent);
  await rules.init();
  const wallet = new WalletService(
    db,
    rules,
    { exposureShards: SHARDS, defaultPlayerBalance: '1000.00' },
    new Metrics(),
    silent,
  );
  return {
    db,
    rules,
    wallet,
    url,
    close: async () => {
      await rules.close();
      await db.end();
    },
  };
}

export async function reset(db: Db): Promise<void> {
  await db.query(
    'TRUNCATE ledger_entries, pending_settlements, exposure, bets, players RESTART IDENTITY CASCADE',
  );
}

let seq = 0;
export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function reserveReq(over: Partial<ReserveRequest> = {}): ReserveRequest {
  return {
    reserveId: uid('R'),
    playerId: 'P-1',
    currency: 'USD',
    stake: '20.00',
    potentialPayout: '40.00',
    selections: [{ eventId: 'E-1', market: 'Ganador del partido', odds: '2.00', isLive: false }],
    ...over,
  };
}

/** Ejecuta load/verify.sql y falla si alguna garantía de dinero está rota. */
export async function assertConsistent(db: Db): Promise<void> {
  const sql = fs.readFileSync(path.resolve(process.cwd(), '../../load/verify.sql'), 'utf8');
  const res = (await db.query(sql)) as unknown as { rows: { garantia?: string; violations?: number }[] }[];
  const table = res.find((r) => r.rows[0]?.garantia !== undefined)!;
  const broken = table.rows.filter((r) => Number(r.violations) > 0);
  expect(broken, `garantías rotas: ${JSON.stringify(broken)}`).toEqual([]);
}

export async function player(db: Db, id: string) {
  const r = await db.query('SELECT * FROM players WHERE id = $1', [id]);
  return r.rows[0] as { balance: string; reserved: string; risk_level: string } & Record<string, unknown>;
}

export async function ledgerCount(db: Db, type?: string): Promise<number> {
  const r = await db.query(
    `SELECT count(*)::int AS n FROM ledger_entries WHERE ($1::text IS NULL OR type = $1)`,
    [type ?? null],
  );
  return r.rows[0].n;
}
