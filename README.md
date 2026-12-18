# GANNAR: billetera con gestión de riesgo

Servicio que decide en tiempo real si acepta una apuesta y mantiene consistentes los saldos simulados bajo carga, reintentos, resultados fuera de orden y caídas de instancias. Incluye el front del jugador, un simulador de actividad y un back office que explica cada decisión de riesgo y permite cambiar las reglas sin desplegar.

| | |
|---|---|
| **Stack** | Node.js 22 + TypeScript, Fastify 5, PostgreSQL 16, Next.js 16 (React 19, Tailwind 4), k6, AWS CDK |
| **URL pública (front + back office)** | **https://d2l6g832c5o272.cloudfront.net** · back office: https://d2l6g832c5o272.cloudfront.net/backoffice (AWS, región `us-east-2`; ver [Despliegue en AWS](#despliegue-en-aws)) |
| **Repositorio** | https://github.com/EmanuelVicente/gannar-wallet-risk (público, con historial de commits por fase) |
| **Diagramas** | [docs/diagramas.md](docs/diagramas.md): (1) componentes, camino de una apuesta y fallos; (2) arquitectura de producción en AWS |
| **Pruebas de carga y resultados** | [load/README.md](load/README.md) |
| **Uso de IA** | [AI.md](AI.md) |

**Resultado en una línea:** en una máquina local, a ~1 000 req/s el p99 medido es de 6,7 ms (objetivo 300 ms) y a 2 650 req/s sobre un único mercado es de 19 ms; una instancia matada con `kill -9` en plena carga no provocó ni un cobro doble ni un saldo negativo; 20 000 resultados mezclados en 60 s terminaron todos liquidados. En AWS (~350 req/s, medido desde Argentina) el p99 del servidor, según el ALB, fue de 94–235 ms con el servicio en caliente, con un pico de ~1 s en el primer minuto en frío. Detalle y limitaciones del entorno en [load/README.md](load/README.md).

---

## Índice

1. [Cómo correrlo](#cómo-correrlo)
2. [La API del proveedor](#la-api-del-proveedor)
3. [Reglas de riesgo y niveles](#reglas-de-riesgo-y-niveles)
4. [Cómo se garantiza la consistencia del dinero](#cómo-se-garantiza-la-consistencia-del-dinero)
5. [Decisiones y alternativas descartadas](#decisiones-y-alternativas-descartadas)
6. [Supuestos](#supuestos)
7. [Observabilidad: explicar un rechazo y dónde se va el tiempo](#observabilidad)
8. [Despliegue en AWS y costo mensual](#despliegue-en-aws)
9. [Qué falta o es limitado](#qué-falta-o-es-limitado)
10. [Estructura del repositorio](#estructura-del-repositorio)

---

## Cómo correrlo

Requisitos: Node ≥ 20.9 (Next.js 16), PostgreSQL 16 con sus herramientas de línea de comandos (`createdb`, `psql`) o Docker, y opcionalmente `k6` para la carga. Los puertos 3000 (web) y 4000 (API) deben estar libres.

**Probarlo en 2 minutos:** con la API y la web levantadas (Opción A o B), abrí http://localhost:3000, elegí una cuota, apostá y mirá la respuesta de la billetera; después abrí http://localhost:3000/backoffice, andá a *Resumen* y lanzá el simulador para ver jugadores, decisiones y exposición en vivo. Sin front, el ejemplo del enunciado funciona directo contra la API:

```bash
curl -s -X POST localhost:4000/wallet/reserve -H 'content-type: application/json' -d '{
  "reserveId":"W-1","playerId":"P-1001","currency":"USD","stake":"20.00","potentialPayout":"184.00",
  "selections":[{"eventId":"E-55","market":"Ganador del partido","odds":"2.30","isLive":false},
                {"eventId":"E-71","market":"Más de 2.5 goles","odds":"4.00","isLive":true}]}'
# -> {"decision":"ACCEPTED","riskLevel":"LOW","balance":"1000.00","available":"980.00",...}
curl -s -X POST localhost:4000/wallet/debit -H 'content-type: application/json' -d '{"reserveId":"W-1"}'
curl -s -X POST localhost:4000/wallet/settle -H 'content-type: application/json' -d '{"reserveId":"W-1","result":"WON","payout":"184.00"}'
```

### Opción A: todo con Docker

```bash
docker compose up --build                 # db + api + nginx + web
docker compose up --build --scale api=2   # 2 réplicas de la API detrás de nginx
```

Front: http://localhost:3000 · Back office: http://localhost:3000/backoffice · API: http://localhost:4000

> Probado de punta a punta: `docker compose up --build` levanta la base, la API, nginx y el front; el front y el back office responden y la reserva del ejemplo devuelve `ACCEPTED`. Si el puerto 5432 está ocupado por un Postgres local, hay que liberarlo o cambiar el mapeo de `db` en `docker-compose.yml`. La Opción B es la que se usó para desarrollar y medir.

### Opción B: Node local (la que se usó para desarrollar y medir)

```bash
createdb gannar && createdb gannar_test    # si tu Postgres pide usuario/clave: postgres://usuario:clave@localhost:5432/gannar
npm install

export DATABASE_URL=postgres://localhost:5432/gannar
npm run db:migrate                         # (la API también migra al arrancar con RUN_MIGRATIONS=true)

# terminal 1: API en :4000
PORT=4000 npm run dev:api
# terminal 2: front + back office en :3000 (reenvía /api/* a la API)
API_URL=http://localhost:4000 npm run dev:web
```

La app **no lee archivos `.env`**: las variables se exportan en la shell (como `DATABASE_URL` arriba). [`.env.example`](.env.example) solo lista las disponibles y sus valores por defecto. Si no tenés Postgres instalado, podés levantar solo la base con `docker compose up -d db` y usar `DATABASE_URL=postgres://gannar:gannar@localhost:5432/gannar` (para las pruebas, crear también `gannar_test`: `docker compose exec db createdb -U gannar gannar_test`, y exportar `TEST_DATABASE_URL=postgres://gannar:gannar@localhost:5432/gannar_test`).

El simulador también se lanza desde el back office (pestaña Resumen) o por consola:

```bash
npm run simulate -- --url http://localhost:4000 --players 60 --rate 25 --duration 90
npm run simulate -- --url http://localhost:4000 --burst 20000 --burst-seconds 60 --concurrency 300
```

### Pruebas

```bash
npm run typecheck && npm run lint
npm test                      # 59 pruebas de integración contra Postgres real (TEST_DATABASE_URL)
./load/run-load.sh            # carga con k6 + verificación de consistencia (ver load/README.md)
```

Las pruebas de dinero no usan mocks: corren contra Postgres e incluyen 50 `reserve`/`debit`/`settle` idénticos en paralelo, 100 reservas simultáneas del mismo jugador con fondos para 20, mezclas aleatorias sobre muchos jugadores, y la comprobación de que **la base se niega** a duplicar un cobro o dejar un saldo negativo aunque la lógica fallara.

---

## La API del proveedor

Todas las rutas existen en `/` y en `/api` (el ALB envía `/api/*` a la API sin reescribir rutas). Montos como **string decimal** (`"20.00"`), nunca número, para no perder centavos.

| Operación | Cuerpo | Respuesta |
|---|---|---|
| `POST /wallet/reserve` | `reserveId`, `playerId`, `currency`, `stake`, `potentialPayout`, `selections[{eventId, market, odds, isLive}]` | `decision` (`ACCEPTED`/`REJECTED`), `riskLevel`, `reasons[]`, `signals[]`, `balance`, `available`, `replayed` |
| `POST /wallet/debit` | `reserveId` | `status` (`DEBITED`…), `balance`, `available`, `replayed` |
| `POST /wallet/settle` | `reserveId`, `result` (`WON`/`LOST`), `payout` (solo si `WON`) | `status` (`SETTLED` o `PENDING_DEBIT`), saldos, `replayed` |
| `POST /wallet/cancel` | `reserveId` | `status: CANCELLED`, saldos (devuelve el monto si ya estaba cobrado) |

Códigos HTTP: `200` toda decisión de negocio (incluida una apuesta **rechazada**: es una respuesta válida), `404 BET_NOT_FOUND`, `409` para conflictos reales (`RESERVE_ID_CONFLICT`: mismo `reserveId` con otro jugador o monto; `SETTLE_CONFLICT`; `BET_REJECTED`; `BET_CANCELLED`; `BET_SETTLED`), `422` datos inválidos (`PAYOUT_ABOVE_POTENTIAL`, `INVALID_RULES`), `503 + Retry-After` ante errores transitorios de la base.

Back office (sin autenticación, ver [límites](#qué-falta-o-es-limitado)): `GET /bo/summary`, `/bo/players`, `/bo/players/:id`, `/bo/decisions`, `/bo/bets/:reserveId` (explicación completa), `/bo/exposure`, `GET|PUT /bo/rules` (con `expectedVersion` y cabecera `x-operator`), `/bo/rules/history`, `/bo/simulator`. Salud: `/health`, `/health/live`; métricas: `/metrics`. Jugador: `GET /players/:id` (solo lectura, 404 si no existe) y `PUT /players/:id` (alta idempotente con saldo simulado); un jugador desconocido que apuesta también se crea con su depósito inicial.

---

## Reglas de riesgo y niveles

El objetivo es que **cada rechazo se pueda explicar en una frase** y que el operador pueda ajustar las reglas sin tocar código. El diseño separa dos preguntas:

1. **¿Quién es este jugador?** Señales de *comportamiento* acumulado suman puntos y definen su **nivel**: Bajo, Medio, Alto o Bloqueado.
2. **¿Qué tiene de riesgosa esta apuesta?** Señales de la *apuesta* pueden **subir el nivel solo para esa decisión**; no castigan al jugador para siempre.

El nivel efectivo es `max(nivel del jugador, nivel por puntaje total)`. Cada nivel tiene **límites duros**; si la apuesta incumple alguno, se rechaza con el motivo concreto. Aparte, la exposición de la casa tiene un tope global.

### Señales de comportamiento (definen el nivel del jugador)

| Señal | Umbral por defecto | Puntos | Por qué |
|---|---|---|---|
| Velocidad (apuestas/min, ventana deslizante de 60 s, **cuenta también las rechazadas**) | ≥ 10 alerta · ≥ 25 alta | +2 · +6 | Un humano rara vez supera 10 apuestas/min; sostener 25 es un bot o un cliente con fallo. La velocidad sola de un bot lo lleva a **Alto** (6 puntos). |
| Tasa de acierto (solo con ≥ 15 apuestas liquidadas) | ≥ 65 % alerta · ≥ 80 % alta | +2 · +4 | Con cuotas normales, acertar sostenidamente por encima del 65 % indica información privilegiada o arbitraje. El mínimo de 15 evita juzgar con muestras pequeñas. |
| Rentabilidad (cobrado / apostado, mismo mínimo) | ≥ 1,5 | +3 | El que cobra 1,5 por cada 1 apostado sostenidamente es rentable contra la casa. Una racha afortunada rara vez cumple las dos condiciones (acierto y rentabilidad). |

Un "sharp" que acierta mucho y cobra de más suma 2–4 + 3 + posible velocidad, y llega a Alto (6 puntos) o Bloqueado (10).

### Señales de la apuesta (solo escalan esta decisión)

| Señal | Umbral | Puntos | Por qué |
|---|---|---|---|
| Salto de monto (≥ 5 apuestas previas) | ≥ 5× su promedio | +2 | Cambio brusco de patrón. |
| Monto sobre saldo disponible | ≥ 50 % | +1 | Apuesta "todo o nada": más riesgo de fraude con medio de pago robado. |
| Cuota alta en vivo | cuota ≥ 5 en una selección en vivo | +2 | En vivo las cuotas se desactualizan segundos: es el vector clásico de "cuota vieja". |
| Combinada larga | ≥ 5 selecciones | +1 | Pagos altos con poca probabilidad: aumenta la varianza de la casa. |
| Pago potencial alto | ≥ 5 000 | +2 | Concentra pérdida potencial en una sola apuesta. |

### Niveles y límites duros

Puntaje total: Medio ≥ 3 · Alto ≥ 6 · Bloqueado ≥ 10.

| Nivel | Monto máx. | Pago máx. | Selecciones máx. | Cuota máx. en vivo |
|---|---|---|---|---|
| Bajo | 500 | 10 000 | 10 | 50 |
| Medio | 200 | 5 000 | 8 | 10 |
| Alto | 50 | 1 000 | 4 | 3 |
| Bloqueado | no se aceptan apuestas | | | |

El editor del back office exige que los límites sean **más estrictos a mayor riesgo** (Bajo ≥ Medio ≥ Alto) y que los umbrales de puntaje sean crecientes.

### Validaciones de integridad (no se confía en el proveedor)

Moneda distinta a la del jugador (`CURRENCY_MISMATCH`), selecciones repetidas (`DUPLICATE_SELECTION`), `potentialPayout` que no coincide con monto × cuotas con tolerancia de max(5 centavos, 0,5 %) (`PAYOUT_MISMATCH`), y fondos insuficientes (`INSUFFICIENT_FUNDS`).

### Exposición de la casa

El pago potencial menos el monto de cada apuesta aceptada suma a la **exposición por evento y mercado** (`exposureLimitPerMarket`, 100 000 por defecto). Si una apuesta no cabe, se rechaza con `EXPOSURE_LIMIT` aunque lleguen mil iguales en paralelo. Una combinada reserva exposición en todos sus mercados o en ninguno. Se libera al liquidar o anular.

### Cambiar reglas sin desplegar

`PUT /bo/rules` valida la configuración (esquema, relaciones entre umbrales y compatibilidad con los shards), la guarda como una **nueva versión** junto con el **diff** (`rule_changes`: quién, cuándo, motivo, qué cambió) y avisa por `NOTIFY` a todas las instancias; si una notificación se perdiera, cada instancia comprueba la versión cada 5 s. Cada decisión guarda la versión de reglas con la que se tomó, así que se puede explicar *con las reglas de ese momento*. Si dos operadores editan a la vez, el segundo recibe un conflicto de versión (`expectedVersion`) en lugar de pisar el cambio.

---

## Cómo se garantiza la consistencia del dinero

**Modelo.** PostgreSQL es la única fuente de verdad; las instancias de la API no guardan estado.

- `players.balance` es el dinero del jugador y `players.reserved` la parte retenida por apuestas aceptadas y aún no cobradas. Disponible = `balance − reserved`.
- `reserve` retiene (`reserved += monto`); `debit` cobra (`reserved −= monto`, `balance −= monto`); `settle` ganador paga (`balance += pago`); `cancel` libera la retención o devuelve el cobro.
- `bets` es una máquina de estados `RESERVED → DEBITED → SETTLED`, con `CANCELLED` y `REJECTED` como finales.
- `ledger_entries` es un libro **solo de inserción** con índice único `(apuesta, tipo)`: es físicamente imposible registrar dos cobros o dos pagos de la misma apuesta.

**Cada garantía y su mecanismo:**

| Garantía del enunciado | Mecanismo | Dónde se prueba |
|---|---|---|
| Una apuesta rechazada deja el saldo intacto | El rechazo solo inserta la fila `bets` (sin movimientos) y una consulta de `verify.sql` comprueba que ninguna rechazada tenga entradas en el libro | `wallet.test.ts`, `verify.sql` |
| Saldo ≥ 0 y reglas respetadas con concurrencia | `SELECT … FOR UPDATE` sobre el jugador: las solicitudes del mismo jugador se serializan y cada una ve el efecto de la anterior. `CHECK (balance >= 0, reserved >= 0, reserved <= balance)` como red de seguridad | 100 reservas simultáneas con fondos para 20; carga con jugadores "hot" |
| Los reintentos no duplican dinero | `reserveId` = clave primaria de `bets`; reintentos devuelven la decisión guardada. `debit`/`settle`/`cancel` bloquean la fila de la apuesta y son idempotentes por estado | 50 operaciones idénticas en paralelo; carga con 8 % de reenvíos y debit/settle duplicados |
| Un reintento tras reinicio o respuesta perdida | No hay estado en memoria: todo se decide con lo guardado | `kill -9` bajo carga |
| Resultados fuera de orden | `settle` antes de `debit` (o antes del `reserve`) se guarda en `pending_settlements`, se responde `PENDING_DEBIT` y se aplica en la misma transacción del `debit` | Tests y ráfaga de 20 000 resultados mezclados |
| Los resultados no se pierden si el servicio falla a medias | Cada operación es una transacción única: o se confirma entera o no queda nada. Un resultado temprano se persiste antes de responder | Caída de instancia con carga + `verify.sql` |
| Sin interbloqueos | Orden global de bloqueo: apuesta → jugador → exposición (ordenada). Se reintenta ante `40P01`/`40001` | Carga concurrente sin errores |

**Cómo se verifica después de cualquier carga:** `load/verify.sql` comprueba 7 invariantes (saldo negativo o sin respaldo; saldo ≠ suma del libro; movimientos duplicados; rechazadas con dinero; estado de apuesta incoherente con el libro; exposición ≠ suma de apuestas abiertas; exposición sobre el tope). Falla con error si alguna tiene una sola violación. Todas las pruebas de `load/results` terminan en 0.

**Exposición sin fila caliente.** Un solo contador por (evento, mercado) serializa todas las apuestas de un partido popular. Se reparte en `EXPOSURE_SHARDS = 8` filas, cada una con presupuesto `tope / 8`, y la reserva se hace con `INSERT … ON CONFLICT DO UPDATE … WHERE liability + x <= presupuesto` (atómico, sin lectura previa). Medido: a 2 650 req/s sobre un único mercado el p99 pasa de **616 ms con 1 fila a 19 ms con 8** (ver [load/README.md](load/README.md)). Costo: un pago potencial mayor que `tope / 8` nunca cabría, así que el editor de reglas lo valida.

---

## Decisiones y alternativas descartadas

| Tema | Elegido | Alternativas descartadas y por qué |
|---|---|---|
| Fuente de verdad | **PostgreSQL con transacciones y bloqueos de fila** | *Redis/colas con eventos:* más rápido en teoría, pero el dinero exige atomicidad entre saldo, libro y exposición; sumar un segundo sistema a mantener consistente añade más riesgo que ganancia con un objetivo de 1 000 req/s, que Postgres cumple con holgura (p99 6,7 ms). *Event sourcing puro:* el libro `ledger_entries` ya da trazabilidad sin su complejidad de lectura. |
| Concurrencia por jugador | **`FOR UPDATE` en la fila del jugador** | *Bloqueos optimistas (versión + reintento):* bajo ráfagas del mismo jugador generan tormentas de reintentos. *`SERIALIZABLE`:* más fallos por serialización sin beneficio, porque la fila del jugador ya es el punto de serialización natural. |
| Idempotencia | **`reserveId` como PK de `bets`** y estado de la máquina de estados | *Tabla `idempotency_keys` aparte:* duplica información y abre una ventana entre "clave guardada" y "efecto aplicado". Con la PK en la propia apuesta, el efecto y la clave se confirman juntos. |
| Decisión de riesgo | **Guardada en la fila `bets`** (decisión, nivel, puntaje, señales, motivos, versión de reglas, tiempos) | *Tabla `decisions` separada:* una escritura más en el camino caliente y un join para explicar; no aporta nada porque hay exactamente una decisión por apuesta. |
| Resultados fuera de orden | **`pending_settlements` durable** | *Rechazar con 409 y que el proveedor reintente:* funciona pero depende de que el proveedor reintente a tiempo; perder un resultado es peor que guardarlo. *Reintentar internamente en memoria:* se perdería en un reinicio. |
| Exposición | **8 shards por (evento, mercado)** | *Una sola fila:* cuello de botella medido. *Contador en Redis:* pierde atomicidad con el saldo. *Calcular sumando apuestas abiertas:* O(n) bajo bloqueo. |
| Reglas de riesgo | **Puntaje por señales + niveles con límites duros, en JSON versionado en la base** | *Reglas en código:* obligan a desplegar para cambiar un umbral. *Un modelo estadístico/ML:* no es explicable en una frase ni auditable para el operador; no hay datos reales para entrenarlo. |
| Reglas en caché | **Cache en memoria + `LISTEN/NOTIFY` + sondeo de 5 s** | *Leer la regla en cada solicitud:* una consulta más por apuesta. *Solo sondeo:* el cambio tardaría hasta 5 s en todos lados; con `NOTIFY` es casi inmediato. |
| Dinero | **`NUMERIC(18,2)` en la base, centavos enteros en TypeScript, strings en el cable** | *`float`:* errores de redondeo. *Centavos enteros en la API:* ambiguo para el proveedor. |
| Cómputo | **ECS Fargate (ARM64)** | *EKS:* mucha más operación para una sola aplicación. *Lambda:* conexiones a Postgres y latencia fría contra un objetivo de p99. *EC2:* parches y capacidad a cargo del equipo. |
| Base en AWS | **RDS PostgreSQL Multi-AZ, sin RDS Proxy** | *Aurora:* mejor conmutación y lecturas escalables, a ~2× el costo, sin necesidad con este volumen. *RDS Proxy:* no hace falta con 120 conexiones y rompe `LISTEN`; queda como escalón siguiente. |
| Front + back office | **Una sola app Next.js**, rutas `/` y `/backoffice` | *Dos apps:* doble despliegue y doble pipeline para una prueba; se separarían si el back office necesitara autenticación y red propias. |
| HTTPS | **ACM + ALB con dominio propio; si no hay dominio, CloudFront con HTTPS** y el ALB solo acepta el encabezado secreto de CloudFront | *HTTP simple:* el enunciado pide HTTPS. *Certificado autofirmado:* no es válido en navegadores. |

---

## Supuestos

El enunciado deja varios puntos abiertos. Estos son los que se asumieron y por qué:

1. **Jugadores desconocidos.** Si llega un `reserve` de un jugador que no existe, se crea con `DEFAULT_PLAYER_BALANCE = 1000.00` en la moneda de la apuesta. Los saldos son simulados y no hay API de "crear jugador" en el enunciado; esto permite que el proveedor genere tráfico sin preparación. En producción real el alta vendría del sistema de cuentas y esto debería rechazarse.
2. **`settle` WON trae el `payout` total** (incluye la devolución del monto) y no puede superar `potentialPayout` (`422 PAYOUT_ABOVE_POTENTIAL`). `LOST` no mueve dinero (el cobro ya ocurrió en `debit`).
3. **Un `settle` o `debit` sobre una apuesta rechazada o cancelada es un conflicto (409)**, no un éxito silencioso. Un `settle` repetido con **otro** resultado también es conflicto: un segundo pago sería peor que un error visible.
4. **`cancel` tras `debit` devuelve el monto.** Tras `settle` no se puede anular (409).
5. **Las rechazadas también cuentan para la velocidad.** Un bot que insiste con apuestas rechazadas debe verse como tal.
6. **Un rechazo es una respuesta `200` con `decision: REJECTED`**, no un error HTTP, porque es un resultado de negocio esperado y así el proveedor no lo reintenta como si fuera una falla.
7. **El pago potencial no se confía:** se recalcula como monto × cuotas y se rechaza si difiere más de la tolerancia.
8. **Una moneda por jugador**; una apuesta en otra moneda se rechaza.
9. **Eventos y cuotas del front son ficticios** (`apps/api/src/modules/events/fixtures.ts`): 5 partidos, dos en vivo. El proveedor real enviaría sus propias cuotas.
10. **Sin autenticación en el back office ni en la API del proveedor** (ver límites). El operador se identifica con un nombre libre que queda en el historial.

---

## Observabilidad

**Explicar un rechazo.** Hay tres caminos, del más cercano al operador al más técnico:

1. **Back office → Decisiones → clic en la fila.** Muestra el motivo en lenguaje claro, las señales con sus puntos, el nivel y su puntaje, las selecciones, la versión de reglas usada, si hubo movimiento de dinero (en un rechazo: "Sin movimientos: el saldo quedó intacto") y los tiempos.
2. **Logs JSON** (una línea por decisión) con `reserveId`, jugador, decisión, nivel, códigos de motivos y señales, y `stageMs` por etapa.
3. **SQL**: toda decisión está en `bets` (`reasons`, `signals`, `rules_version`, `timings`).

Ejemplo de línea de log:

```json
{"level":30,"time":1797596977619,"evt":"reserve","reserveId":"K6-1797596974-8-1-6","playerId":"K6-1797596974-HOT1",
 "decision":"REJECTED","riskLevel":"HIGH","reasons":["INSUFFICIENT_FUNDS"],"signals":["VELOCITY_HIGH"],
 "stageMs":{"acquireMs":0,"lockMs":0.18,"riskMs":0.03,"insertBetMs":0.28,"updatePlayerMs":0.28,"commitMs":0.24,"totalMs":1.47},"msg":"reserve"}
```

(Línea real de la prueba de carga. En otra línea del mismo jugador, `lockMs: 15.71` de un `totalMs: 30.06` muestra que el tiempo se fue esperando el bloqueo del jugador, no calculando riesgo.)

**Dónde se va el tiempo.** Cada reserve mide las etapas: `acquire` (conexión del pool), `lock` (esperar el bloqueo del jugador), `risk` (evaluar, ~0,02 ms), `insertBet`, `exposure`, `updatePlayer`, `commit` y `total`. `GET /metrics` expone p50/p95/p99 por etapa y por ruta. En la corrida local de ~1 000 req/s, el p99 del `reserve` visto por el servidor fue 8 ms (11 ms medido por k6, que suma la red local) y la mayor parte fue **espera del bloqueo del jugador** (`lockMs` p99 3,7 ms), seguido de `commit`: el motor de riesgo casi no cuesta. Las solicitudes HTTP lentas (> 250 ms) y los errores se loguean siempre como `request lenta o con error`, y las decisiones de más de 100 ms también.

**En AWS:** logs a CloudWatch, dashboard `gannar-billetera` (latencia p50/p95/p99 con línea de 300 ms, solicitudes y 5xx, CPU/memoria, instancias sanas, Postgres) y alarmas por p99 > 300 ms, 5xx, instancia no sana, CPU y conexiones de la base, y espacio libre.

**Costo de los logs a 1 000 req/s.** Una línea por decisión son ~1,3 TB/mes (≈ 650 USD de ingesta). Por eso `LOG_ACCEPTED_SAMPLE` (5 % en AWS): los **rechazos y las solicitudes lentas siempre se loguean**; las aceptadas se muestrean. Nada se pierde para explicar un caso, porque la decisión completa queda también en la tabla `bets`.

---

## Despliegue en AWS

Infraestructura como código en [`infra/cdk`](infra/cdk) (AWS CDK, TypeScript). Diagrama en [docs/diagramas.md](docs/diagramas.md#diagrama-2-arquitectura-de-producción-en-aws).

**Estado:** desplegado y funcionando en una cuenta real, en **`us-east-2` (Ohio)**, modo sin dominio propio (HTTPS vía CloudFront): https://d2l6g832c5o272.cloudfront.net. Se eligió `us-east-2` porque la política de la organización de AWS de la cuenta restringe `us-east-1` y `us-west-2` a servicios globales; la región se puede cambiar con `GANNAR_REGION`. El modo con dominio propio (ACM + Route 53) solo se sintetizó, **no se desplegó**.

Verificado en el despliegue real: reserva aceptada, reintento idéntico devuelve la misma respuesta sin cobrar dos veces, rechazo con saldo intacto, resultado de la apuesta, y acceso directo al ALB sin el encabezado secreto responde 403. Resultados de carga en AWS en [load/README.md](load/README.md#resultados-en-aws).

Qué crea:

- **Red:** VPC en 2 zonas, subredes públicas (ALB, NAT), privadas (tareas) y aisladas (base de datos, sin ruta a internet).
- **Cómputo:** ECS Fargate ARM64. API: ≥ 2 tareas (0,5 vCPU / 1 GB), autoescalado a 6 por CPU 55 % y por solicitudes/tarea; front: 2 tareas. `minHealthyPercent: 100` y circuit breaker con rollback; `stopTimeout` de 30 s para cerrar ordenadamente (SIGTERM).
- **Base:** RDS PostgreSQL 16 `db.t4g.medium` Multi-AZ, 50 GB gp3 cifrado (hasta 200), backups de 7 días, Performance Insights, credenciales generadas en Secrets Manager.
- **Entrada:** ALB con rutas `/api/*`, `/wallet/*`, `/health*` → API y `/*` → front. HTTPS por **(a)** dominio propio + ACM + Route 53 o **(b)** CloudFront con `*.cloudfront.net` y encabezado secreto hacia el ALB.
- **Operación:** logs, dashboard, 6 alarmas con SNS (email opcional).

```bash
cd infra/cdk && npm install
# Con dominio propio:
npx cdk deploy -c domainName=billetera.midominio.com -c hostedZoneId=Z… -c hostedZoneName=midominio.com -c alarmEmail=yo@correo.com
# Sin dominio (HTTPS vía CloudFront):
npx cdk bootstrap && npx cdk deploy
# Limpiar todo al terminar de evaluar:
npx cdk destroy
```

Requiere Docker en la máquina que despliega (CDK construye y publica las imágenes en ECR) y credenciales con permisos de CloudFormation/ECS/RDS/EC2/IAM.

**Qué código corre en AWS.** Cada despliegue estampa el commit de git en la API (`GIT_SHA`, lo calcula `infra/cdk/bin/app.ts`) y lo expone en `/health`. Si hay cambios sin commitear, el valor termina en `-dirty`: despliega siempre desde un árbol limpio.

```bash
curl -s https://d2l6g832c5o272.cloudfront.net/api/health | jq .commit   # lo que corre en AWS
git rev-parse HEAD                                                       # lo que tienes en local
```

Por defecto la base se **elimina** con la pila (`cdk destroy` no deja nada facturando). Para conservar una copia final: `npx cdk destroy` tras desplegar con `-c snapshotOnDelete=true`. La pila de prueba cuesta ≈ 8 USD/día encendida: **destruirla al terminar de evaluar**.

### Costo mensual estimado (precios de us-east-1; us-east-2 es equivalente, bajo demanda, precios públicos aproximados)

Estimación de orden de magnitud: **verificarla con el AWS Pricing Calculator** antes de comprometerse.

| Concepto | Despliegue de prueba (el del CDK) | Producción a ~1 000 req/s sostenidos |
|---|---|---|
| Fargate API (ARM) | 2 × 0,5 vCPU/1 GB ≈ 29 USD | ~5 tareas promedio ≈ 72 USD |
| Fargate front | 2 × 0,25 vCPU/0,5 GB ≈ 14 USD | ≈ 14 USD |
| RDS PostgreSQL Multi-AZ | `db.t4g.medium` ≈ 95 USD + 50 GB ≈ 12 USD | `db.m7g.large` ≈ 240 USD + 200 GB ≈ 46 USD |
| ALB | ≈ 16 USD + ~6 USD LCU | ≈ 16 USD + ~35 USD LCU |
| NAT Gateway | 1 ≈ 34 USD | 2 (alta disponibilidad) ≈ 75 USD con datos |
| IPv4 públicas (ALB ×2, NAT) | ≈ 11 USD | ≈ 15 USD |
| CloudWatch (logs, Container Insights, alarmas) | ≈ 10 USD | ≈ 75 USD (logs muestreados; **≈ 650 USD sin muestreo**) |
| CloudFront, Secrets Manager, ECR, SNS | ≈ 2 USD | ≈ 5 USD |
| **Total aproximado** | **≈ 230 USD/mes (≈ 7,6 USD/día)** | **≈ 590 USD/mes** (rango 550–650) |

Cómo bajar el costo si hiciera falta: RDS Single-AZ (−53 USD, pero sin conmutación automática), Fargate Spot para el front (−70 % de esa línea), `natGateways=1` (ya es el valor del despliegue de prueba), endpoints de VPC en lugar de NAT para logs/ECR, o Savings Plans (≈ −20 % de cómputo). El dato que más mueve la cuenta no es el cómputo: es la **base de datos** y el **volumen de logs**.

---

## Qué falta o es limitado

- **El primer `cdk deploy` necesitó ajustes** que no se veían en `cdk synth` (descripciones de *security groups*, `HOSTNAME` de Next.js en Fargate, región permitida por la organización); ya están corregidos en el repo.
- **Las pruebas locales corren en una sola máquina** (k6, Postgres y las instancias comparten CPU, sin red). Las de AWS se lanzaron desde una notebook en Argentina hacia Ohio, por lo que **~180 ms de cada medición del cliente son red**; por eso se contrastan con el tiempo medido por el ALB (ver [load/README.md](load/README.md#resultados-en-aws)). No se ejercitaron cargas de 1 000 req/s en AWS: se probaron ~350 req/s.
- **Sin autenticación** ni autorización: cualquiera con la URL puede usar el back office y la API del proveedor. Para producción: SSO/OIDC en el back office, firma HMAC o mTLS para el proveedor, y reglas WAF con límites por IP. Está fuera del alcance del enunciado.
- **TLS a RDS sin verificar el certificado** (`PGSSLMODE=no-verify`): cifrado, pero sin validar el servidor. Endurecimiento: incluir el bundle de CA de RDS y `verify-full`.
- **Cuotas y eventos ficticios**; la liquidación de la UI ("Simular: ganó/perdió") es una simulación del proveedor.
- **Un solo escritor de Postgres**: escala verticalmente. A partir de decenas de miles de req/s habría que particionar jugadores por *shard* de base.
- **Failover de RDS Multi-AZ** no se ejercitó; lo cubre la idempotencia + `503/Retry-After`, pero no se midió el tiempo real.

---

## Estructura del repositorio

```
apps/api        API Fastify, un módulo por dominio en src/modules/ (wallet, risk, players, backoffice,
                simulator, events, health; cada uno con su routes.ts), transversales en src/ y src/http/,
                tests de integración en test/
apps/web        Next.js: front del jugador (/) y back office (/backoffice), estilo GANNAR
apps/simulator  Simulador (librería + CLI): perfiles, reintentos, duplicados, ráfagas de resultados
packages/shared Esquemas zod, utilidades de dinero, configuración de riesgo y DTOs de respuesta (compartidos API/web)
db/migrations   Esquema SQL (CHECKs, índices únicos)
load/           k6, balanceador de prueba, verify.sql, resultados medidos
infra/          CDK de AWS, nginx local
docs/           Diagramas
```
