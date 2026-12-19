# Diagramas

GitHub renderiza Mermaid directamente. Los dos diagramas pedidos son:

1. [Componentes, camino de una apuesta y fallos](#diagrama-1-componentes-camino-de-una-apuesta-y-fallos)
2. [Arquitectura de producción en AWS](#diagrama-2-arquitectura-de-producción-en-aws)

---

## Diagrama 1: componentes, camino de una apuesta y fallos

### 1a. Componentes

```mermaid
flowchart LR
  subgraph Clientes
    P[Front del jugador<br/>Next.js /]
    BO[Back office<br/>Next.js /backoffice]
    SIM[Simulador<br/>perfiles, reintentos, rafagas]
    PROV[Proveedor de apuestas<br/>reserve / debit / settle / cancel]
  end

  subgraph "API (Fastify, sin estado, N instancias)"
    direction TB
    ROUTES[Rutas HTTP<br/>validacion zod]
    WALLET[WalletService<br/>maquina de estados + idempotencia]
    RISK[Motor de riesgo<br/>funciones puras]
    RULES[(Cache de reglas<br/>version + LISTEN)]
    BOSVC[BackOffice<br/>consultas y explicaciones]
    PLSVC[PlayersRepository<br/>alta y consulta de jugadores]
    SIMCTL[SimulatorService<br/>lanza y detiene simulaciones]
    OBS[Logs por etapa + /metrics]
  end

  subgraph "PostgreSQL (unica fuente de verdad)"
    PL[(players<br/>balance, reserved)]
    BETS[(bets<br/>estado + decision + senales + tiempos)]
    LED[(ledger_entries<br/>append-only, unico por apuesta y tipo)]
    PEND[(pending_settlements<br/>resultados fuera de orden)]
    EXP[(exposure<br/>por evento, mercado y shard)]
    RR[(risk_rules + rule_changes)]
    SR[(simulator_runs)]
  end

  PROV --> ROUTES
  SIM --> ROUTES
  P --> ROUTES
  BO --> ROUTES
  ROUTES --> WALLET --> RISK
  WALLET --> PL & BETS & LED & PEND & EXP
  RISK -. lee .-> RULES
  RULES <--> RR
  ROUTES --> BOSVC --> BETS & PL & EXP & RR
  ROUTES --> PLSVC --> PL
  WALLET -. "alta de jugador nuevo" .-> PLSVC
  BO -- "PUT /bo/rules" --> RR
  RR -. "NOTIFY rules_changed" .-> RULES
  BO -- "start / stop" --> SIMCTL --> SR
  SIMCTL -. lanza .-> SIM
  WALLET --> OBS
```

### 1b. Camino de una apuesta y dónde se puede fallar

```mermaid
sequenceDiagram
  autonumber
  participant Prov as Proveedor
  participant LB as ALB
  participant API as API (cualquier instancia)
  participant DB as PostgreSQL

  Prov->>LB: POST /wallet/reserve (reserveId, jugador, monto, pago, selecciones)
  LB->>API: reenvia a una instancia sana
  API->>DB: SELECT bet WHERE reserve_id (camino rapido de reintentos)
  alt ya existe (reintento)
    DB-->>API: decision guardada
    API-->>Prov: misma decision, replayed=true (sin tocar dinero)
  else es nueva
    API->>DB: BEGIN
    API->>DB: SELECT player FOR UPDATE (serializa al jugador)
    Note over API: assess(): señales del jugador + de la apuesta,<br/>nivel, limites, moneda, pago = monto x cuotas, fondos
    alt rechazada
      API->>DB: INSERT bet REJECTED (motivos, señales, version de reglas, tiempos)
      API->>DB: UPDATE player: solo nivel y contadores de riesgo
      Note over DB: balance y reserved NO cambian, sin ledger
    else aceptada
      API->>DB: INSERT bet RESERVED
      API->>DB: UPSERT exposure (shard) ... WHERE liability + x <= presupuesto
      alt no cabe en la exposicion
        API->>DB: ROLLBACK y 2da transaccion: INSERT bet REJECTED (EXPOSURE_LIMIT)
      else cabe
        API->>DB: UPDATE player SET reserved = reserved + monto (CHECK reserved <= balance)
        API->>DB: INSERT ledger RESERVE
      end
    end
    API->>DB: COMMIT (todo o nada)
    API-->>Prov: decision, nivel, motivos, saldo
  end

  Prov->>API: POST /wallet/debit (reserveId)
  API->>DB: lock bet -> lock player: reserved -= monto, balance -= monto, ledger DEBIT, estado DEBITED
  Prov->>API: POST /wallet/settle (WON con pago / LOST)
  alt el cobro aun no llego (fuera de orden)
    API->>DB: INSERT pending_settlements, responde PENDING_DEBIT
    Note over API,DB: al llegar el debit se aplica el resultado en la misma transaccion
  else DEBITED
    API->>DB: WON: balance += pago, ledger PAYOUT, libera exposicion
    API->>DB: LOST: solo libera exposicion
  end
  Prov->>API: POST /wallet/cancel (reserveId)
  alt RESERVED
    API->>DB: libera la retencion, ledger RELEASE, libera exposicion
  else DEBITED
    API->>DB: devuelve el monto, ledger REFUND, libera exposicion
  else SETTLED
    API-->>Prov: 409, ya liquidada
  end
```

### 1c. Qué pasa cuando algo falla

| Fallo | Qué ocurre | Por qué no se pierde ni se duplica dinero |
|---|---|---|
| El proveedor no recibe respuesta y reintenta a los 2 s | Se reenvía el mismo `reserveId` | `reserveId` es la clave primaria de `bets`: el reintento devuelve la decisión guardada (`replayed: true`). Si el original sigue en curso, el segundo espera el bloqueo del jugador y ve la fila ya confirmada. |
| Reenvío después de recibir respuesta, o tras reiniciar el proveedor | Igual que arriba | Misma garantía, no depende de memoria. |
| 2 solicitudes distintas del mismo jugador en el mismo ms | Se serializan con `SELECT … FOR UPDATE` sobre el jugador | El saldo y las señales se leen ya con el efecto de la anterior. Prueba: 100 reservas simultáneas con fondos para 20. |
| `debit` o `settle` duplicado, en paralelo | Se bloquea la fila de la apuesta; el segundo ve el estado final | Índice único `(bet_id, type)` en `ledger_entries`: la base se niega a registrar dos cobros aunque el código fallara. |
| `settle` antes que `debit` (o antes que el propio `reserve`) | Se guarda en `pending_settlements` y se responde `PENDING_DEBIT` | Es durable: se aplica en la misma transacción que el `debit`. |
| Una instancia muere en medio de una transacción | Postgres deshace la transacción | Cada operación es una transacción: todo o nada. El proveedor reintenta y la idempotencia lo resuelve. Probado con `kill -9` bajo carga. |
| Cae una instancia o una zona | El ALB deja de enviarle tráfico en ~20 s; ECS lanza una tarea nueva | La API no guarda estado local (solo un caché de reglas que se vuelve a leer). |
| Cae la base primaria | RDS Multi-AZ conmuta a la réplica síncrona (1–2 min) | Las solicitudes en ese lapso devuelven 503 + `Retry-After`; el proveedor reintenta. No se confirmó nada que no esté replicado. |
| Deadlock o conflicto de serialización | Se reintenta la transacción completa (hasta 4 intentos) | Orden global de bloqueo: apuesta → jugador → exposición (ordenada). |
| Se cambia una regla de riesgo | Se aplica en segundos a todas las instancias | `NOTIFY` por Postgres, con sondeo cada 5 s como respaldo. Cada decisión guarda la versión de reglas con la que se tomó. |

---

## Diagrama 2: arquitectura de producción en AWS

```mermaid
flowchart TB
  user([Jugadores, operadores<br/>y proveedor de apuestas])

  subgraph edge["Borde"]
    cf["CloudFront<br/>HTTPS *.cloudfront.net<br/>(o dominio propio + ACM + Route 53)"]
  end

  subgraph vpc["VPC 10.0.0.0/16 - us-east-2 - 2 zonas de disponibilidad"]
    direction TB

    subgraph pub["Subredes publicas"]
      alb["Application Load Balancer<br/>/api/*  /wallet/*  /health* -> API<br/>/* -> Web<br/>health check /health/live cada 10 s"]
      nat["NAT Gateway"]
    end

    subgraph app["Subredes privadas (app)"]
      subgraph ecs["ECS Fargate (ARM64)"]
        api1["api tarea 1<br/>AZ-a"]
        api2["api tarea 2<br/>AZ-b"]
        apiN["api tareas 3..6<br/>autoescalado CPU 55 % / requests"]
        web1["web tarea 1"]
        web2["web tarea 2"]
      end
    end

    subgraph data["Subredes aisladas (datos, sin ruta a internet)"]
      rdsP[("RDS PostgreSQL 16<br/>primaria AZ-a")]
      rdsS[("Replica sincrona<br/>AZ-b (Multi-AZ)")]
    end
  end

  subgraph ops["Operacion"]
    cw["CloudWatch<br/>Logs JSON, metricas, dashboard"]
    alarms["Alarmas: p99 > 300 ms, 5xx,<br/>instancia no sana, CPU y conexiones de DB"]
    sns["SNS -> email"]
    sm["Secrets Manager<br/>credenciales de la DB"]
    ecr["ECR<br/>imagenes api y web"]
  end

  user -->|HTTPS| cf -->|HTTP + encabezado secreto| alb
  user -.->|HTTPS directo si hay dominio| alb
  alb --> api1 & api2 & apiN
  alb --> web1 & web2
  api1 & api2 & apiN -->|"TLS, 20 conexiones por tarea"| rdsP
  rdsP <-->|replicacion sincrona| rdsS
  api1 & api2 & apiN -.->|salida: imagenes, logs, secretos| nat
  api1 & api2 & apiN --> cw
  alb --> cw
  rdsP --> cw
  cw --> alarms --> sns
  sm -.->|inyecta DB_USER y DB_PASSWORD| api1 & api2 & apiN
  ecr -.->|pull| ecs
```

Decisiones de infraestructura (detalle y alternativas en el README):

- **2 zonas, 2 tareas mínimas por servicio.** Perder una tarea, una zona o desplegar una versión no corta el servicio (`minHealthyPercent: 100`, circuit breaker con rollback).
- **Base en subredes aisladas.** Solo el grupo de seguridad de la API puede llegar al puerto 5432.
- **Sin RDS Proxy.** 6 tareas × 20 conexiones = 120, lejos del máximo de la instancia; además la API usa `LISTEN` y bloqueos de transacción que obligan a fijar la conexión.
- **Una sola URL pública.** El ALB enruta por ruta: `/api/*` y `/wallet/*` a la API, el resto al front.
