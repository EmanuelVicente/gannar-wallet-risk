#!/usr/bin/env bash
# Ráfaga de fin de partido: N apuestas y luego N resultados mezclados (con duplicados y con
# resultados que llegan antes del cobro). Por defecto N=20000, la cifra por minuto del enunciado,
# pero aquí se envían lo más rápido posible. Reparte la carga entre 2 instancias.
set -euo pipefail
cd "$(dirname "$0")/.."
N="${N:-20000}"
LABEL="${LABEL:-burst-${N}}"
DB="gannar_load"
export DATABASE_URL="postgres://localhost:5432/${DB}"
OUT="load/results/${LABEL}"
mkdir -p load/results
PIDS=()
trap 'for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done' EXIT

dropdb --if-exists "$DB" >/dev/null && createdb "$DB"
npm run build -w @gannar/api >/dev/null 2>&1
for port in 4101 4102; do
  PORT="$port" LOG_LEVEL=warn RUN_MIGRATIONS=$([ "$port" = 4101 ] && echo true || echo false) MIGRATIONS_DIR="$PWD/db/migrations" \
    node apps/api/dist/server.cjs >"${OUT}.api-${port}.log" 2>&1 &
  PIDS+=("$!")
  for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:${port}/health" >/dev/null && break; sleep 0.5; done
done
node load/lb.mjs 4200 http://127.0.0.1:4101 http://127.0.0.1:4102 >/dev/null 2>&1 &
PIDS+=("$!")
sleep 1

START=$(date +%s)
npx tsx apps/simulator/src/cli.ts --url http://127.0.0.1:4200 --players 400 --burst "$N" --concurrency "${CONCURRENCY:-64}" --seed 7 2>&1 | tee "${OUT}.txt"
END=$(date +%s)
echo ">> duración total: $((END - START)) s" | tee -a "${OUT}.txt"

echo ">> estado final de las apuestas" | tee -a "${OUT}.txt"
psql "$DATABASE_URL" -c "select state, count(*) from bets group by 1 order by 1" | tee -a "${OUT}.txt"
psql "$DATABASE_URL" -c "select count(*) as resultados_pendientes from pending_settlements" | tee -a "${OUT}.txt"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f load/verify.sql | tee -a "${OUT}.txt"
