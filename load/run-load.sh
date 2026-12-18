#!/usr/bin/env bash
# Orquesta una prueba de carga local reproducible:
#   1. base nueva + migraciones
#   2. dos instancias de la API (como dos tareas de Fargate)
#   3. k6 contra ambas (o contra un balanceador si MODE=failover)
#   4. verificación de consistencia del dinero (load/verify.sql)
#
# Variables: MODE=direct|failover  DURATION=60s  BET_RATE=300  HOT_RATE=15  EXPOSURE_SHARDS=8
#            DB_POOL_MAX=20  LABEL=nombre-del-resultado
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${MODE:-direct}"
LABEL="${LABEL:-$MODE}"
SHARDS="${EXPOSURE_SHARDS:-8}"
DB="gannar_load"
export DATABASE_URL="postgres://localhost:5432/${DB}"
mkdir -p load/results
OUT="load/results/${LABEL}"
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done
  for f in "${OUT}".api-*.pid; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true; done
}
trap cleanup EXIT

echo ">> base ${DB} nueva"
dropdb --if-exists "$DB" >/dev/null
createdb "$DB"

echo ">> compilando API"
npm run build -w @gannar/api >/dev/null 2>&1

start_api() {
  local port="$1"
  PORT="$port" LOG_LEVEL=info EXPOSURE_SHARDS="$SHARDS" DB_POOL_MAX="${DB_POOL_MAX:-20}" RUN_MIGRATIONS="$2" \
    MIGRATIONS_DIR="$PWD/db/migrations" node apps/api/dist/server.cjs >"${OUT}.api-${port}.log" 2>&1 &
  PIDS+=("$!")
  echo "$!" >"${OUT}.api-${port}.pid"
}

wait_health() {
  for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$1/health" >/dev/null && return 0; sleep 0.5; done
  echo "la API en :$1 no arrancó"; exit 1
}

echo ">> arrancando 2 instancias (exposure shards = ${SHARDS})"
start_api 4101 true; wait_health 4101
start_api 4102 false; wait_health 4102

BASES="http://127.0.0.1:4101,http://127.0.0.1:4102"
if [ "$MODE" = "failover" ]; then
  node load/lb.mjs 4200 http://127.0.0.1:4101 http://127.0.0.1:4102 >"${OUT}.lb.log" 2>&1 &
  PIDS+=("$!")
  sleep 1
  BASES="http://127.0.0.1:4200"
  (
    # A mitad de la prueba se mata una instancia con SIGKILL (sin cierre ordenado).
    sleep "${KILL_AFTER:-20}"
    echo ">> $(date +%T) matando la instancia :4102 con SIGKILL"
    kill -9 "$(cat "${OUT}.api-4102.pid")" 2>/dev/null || true
    sleep "${RESTART_AFTER:-10}"
    echo ">> $(date +%T) reiniciando la instancia :4102"
    start_api 4102 false
  ) &
  PIDS+=("$!")
fi

echo ">> k6 (${MODE}) -> ${BASES}"
set +e
k6 run -e BASE_URLS="$BASES" -e RUN_ID="$(date +%s)" -e SUMMARY_FILE="${OUT}.summary.json" \
  ${DURATION:+-e DURATION="$DURATION"} ${BET_RATE:+-e BET_RATE="$BET_RATE"} ${HOT_RATE:+-e HOT_RATE="$HOT_RATE"} \
  load/wallet.k6.js 2>&1 | tee "${OUT}.k6.raw"
K6_STATUS=${PIPESTATUS[0]}
grep -v "^running (\|^bets  *\[\|^hot  *\[\|^bets ✓\|^hot  ✓\|^$" "${OUT}.k6.raw" >"${OUT}.k6.txt" || true; rm -f "${OUT}.k6.raw"
set -e

[ "$MODE" = "failover" ] && { echo ">> lb: $(curl -s http://127.0.0.1:4200/__lb/stats)"; }

echo ">> métricas del servidor (p50/p95/p99 por etapa, instancia :4101)"
curl -s http://127.0.0.1:4101/metrics | tee "${OUT}.metrics-4101.json" | head -c 1500; echo

echo ">> verificación de consistencia"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f load/verify.sql | tee "${OUT}.verify.txt"
echo ">> consistencia OK. k6 exit=${K6_STATUS}"
exit "$K6_STATUS"
