# Pruebas de carga y de caídas

Todo es reproducible con los scripts de esta carpeta. Requisitos: `k6`, `psql`, Postgres 16 local y `npm install`.

| Script | Qué hace |
|---|---|
| `run-load.sh` | Base nueva, 2 instancias de la API, k6 y verificación de consistencia. `MODE=failover` agrega un balanceador y mata una instancia. |
| `run-burst.sh` | Ráfaga de fin de partido: 20 000 apuestas y 20 000 resultados mezclados, con duplicados y resultados antes del cobro. |
| `wallet.k6.js` | Escenarios de k6 (`bets` y `hot`). |
| `lb.mjs` | Balanceador mínimo que hace de ALB en la prueba de caída. |
| `verify.sql` | 7 garantías de dinero que deben dar 0 violaciones. Falla con error si no. |

```bash
LABEL=main DURATION=120s ./load/run-load.sh                       # ~1000 req/s
MODE=failover RETRIES=3 DURATION=60s ./load/run-load.sh           # mata una instancia con SIGKILL
ONE_MARKET=1 EXPOSURE_SHARDS=1 BET_RATE=800 HOT_RATE=30 DURATION=40s ./load/run-load.sh
./load/run-burst.sh
```

## Qué se mide

- **`bets`**: cada iteración es un flujo completo del proveedor, repartido entre 2 instancias:
  reserve → debit → settle (o cancel). Incluye reenvíos del mismo reserve (8 %), un debit duplicado en
  paralelo con el settle (6 %), resultados antes del cobro (5 %) y anulaciones (3 %).
  Con 300 iteraciones/s da ~1000 solicitudes/s.
- **`hot`**: 15 lotes/s de 6 solicitudes simultáneas del mismo jugador (5 reserves distintos y 1 repetido).
  Es el caso que rompe una billetera sin bloqueo por jugador.
- Los umbrales de k6 fallan la corrida si el p99 de cualquier operación supera 300 ms, si hay algún
  error de servidor o si un reintento devuelve una decisión distinta.

## Resultados (ejecutados el 2026-12-18)

Entorno: **una sola máquina** (MacBook, 10 núcleos) con k6, Postgres 16 y las 2 instancias de la API
compartiendo CPU. No hay red entre componentes. En AWS se suma 1–3 ms de red dentro de la VPC, y
Postgres corre en una instancia aparte. Los números sirven para comparar y para detectar cuellos de
botella, no son una promesa para producción.

| Prueba | Carga | p50 | p95 | p99 | max | Errores | Consistencia |
|---|---|---|---|---|---|---|---|
| Principal (120 s) | 1 030 req/s, 123 590 solicitudes | 1,1 ms | 3,8 ms | **6,7 ms** | 163 ms | 0 | 7/7 OK |
| Un solo mercado, 1 shard (60 s) | 1 039 req/s | 1,0 ms | 3,8 ms | 7,3 ms | 219 ms | 0 | 7/7 OK |
| Un solo mercado, 8 shards (60 s) | 1 038 req/s | 1,1 ms | 3,8 ms | 6,6 ms | 137 ms | 0 | 7/7 OK |
| **Estrés**, un mercado, **1 shard** (40 s) | 2 650 req/s | 111 ms | 458 ms | **616 ms** | 945 ms | 0 | 7/7 OK |
| **Estrés**, un mercado, **8 shards** (40 s) | 2 687 req/s | 1,3 ms | 4,4 ms | **19,4 ms** | 141 ms | 0 | 7/7 OK |
| Caída de una instancia (60 s) | 1 039 req/s | 1,3 ms | 4,3 ms | 10,7 ms | 194 ms | 0 finales | 7/7 OK |
| Ráfaga 20 000 + 20 000 resultados (60 s) | ~700 req/s | 4,9 ms | 16,6 ms | 59 ms | 157 ms | 0 | 7/7 OK |

Detalle por operación de la corrida principal (p99): reserve 11,1 ms, debit 4,0 ms, settle 3,7 ms, cancel 2,9 ms.

### Lo que se aprende

1. **Con 1 000 req/s el p99 queda muy por debajo de 300 ms** (6,7 ms) y con margen de 2,5×: a 2 650 req/s sigue en 19 ms.
2. **La fila de exposición por mercado es un cuello de botella real con tráfico concentrado.** A 1 000 req/s,
   1 shard y 8 shards rinden igual (la transacción es corta). Al subir a 2 650 req/s sobre un único mercado,
   con 1 shard el p99 sube a 616 ms porque todas las transacciones esperan la misma fila; con 8 shards queda en 19 ms.
   Por eso el tope se reparte en 8 filas (`EXPOSURE_SHARDS`). El costo es que cada shard tiene 1/8 del tope.
3. **Caída de una instancia (`kill -9` a los 20 s, reinicio a los 30 s):** el balanceador desvió el tráfico. Solo 2 solicitudes
   que estaban en vuelo recibieron 502 y se reintentaron con el mismo cuerpo; el tráfico no se interrumpió. No hubo
   ningún cobro doble ni saldo negativo (`verify.sql` en 0). El reintento es seguro porque la billetera es idempotente por `reserveId`.
4. **Ráfaga de fin de partido:** 20 000 resultados en 60 s (el volumen por minuto del enunciado), mezclados, con
   10 % de duplicados y resultados antes del cobro. Estado final: 20 000 apuestas `SETTLED`, 0 resultados pendientes.
5. Las rechazadas de la corrida principal (~19 %) vienen sobre todo de los jugadores `hot` (20 jugadores con 5
   solicitudes simultáneas de 40,00 cada una): suben de nivel por velocidad y se quedan sin saldo disponible.
   Es lo esperado y el saldo nunca bajó de cero. Los motivos exactos de cada rechazo quedan en `bets.reasons`.

Los resúmenes completos de k6 están en `results/*.summary.json`, los tiempos por etapa del servidor en
`results/*.metrics-*.json` y las verificaciones en `results/*.verify.txt`.

## Resultados en AWS

Despliegue real en `us-east-2` (2 tareas de API de 0,5 vCPU, RDS `db.t4g.medium` Multi-AZ), contra la URL pública de CloudFront. k6 corrió **desde una notebook en Argentina**, con `API_PREFIX=/api`:

```bash
k6 run -e BASE_URLS=https://d2l6g832c5o272.cloudfront.net -e API_PREFIX=/api -e DURATION=90s -e BET_RATE=100 -e HOT_RATE=5 -e RETRIES=2 load/wallet.k6.js
```

| Corrida | Carga | Cliente p50 / p99 | Servidor (ALB) p50 / p99 | Errores | Decisiones cambiadas |
|---|---|---|---|---|---|
| 1, **en frío** (60 s) | 352 req/s, 21 494 solicitudes | 183 ms / 834 ms (reserve 992 ms) | ~11 ms / **1 008 ms** (primer minuto) | 0 | 0 |
| 2, **en caliente** (90 s) | 347 req/s, 31 684 solicitudes | 183 ms / **319 ms** (reserve 338 ms) | ~9 ms / **94 – 235 ms** por minuto | 0 | 0 |

Cómo leerlo, sin maquillar:

- **Los ~180 ms del cliente son red** (Argentina → Ohio con TLS y CloudFront), no tiempo de servicio. El ALB mide ~9–11 ms de mediana en la API. Por eso el p99 que medimos desde la notebook (319–338 ms) queda apenas por encima de 300 ms: el servidor aporta, en caliente, entre 94 y 235 ms en el p99.
- **El primer minuto, en frío, tuvo un p99 de ~1 s** en el servidor: con la API recién desplegada, las conexiones a RDS (TLS) y el JIT de Node se calientan con la primera ráfaga. La CPU no era el límite (API ≤ 24 %, RDS ≤ 8 %). Una mitigación sin implementar: precalentar el pool de conexiones al arrancar y antes de entrar al balanceador.
- La consistencia no se vio afectada: 0 errores de servidor y 0 decisiones cambiadas entre reintentos.
- **No verificado en AWS:** `verify.sql` sobre RDS (la base está en subredes aisladas) ni la carga de 1 000 req/s. Esas cifras (p99 de 6,7 ms) son las locales de arriba.
