-- Modelo de datos de la billetera con gestión de riesgo.
--
-- Principios:
--   * PostgreSQL es la única fuente de verdad: las instancias de la API no guardan estado.
--   * Dinero siempre en NUMERIC(18,2). Nunca float.
--   * Los CHECK de la base son la última red de seguridad: aunque la lógica de la aplicación
--     tuviera un error, la base se niega a dejar un saldo negativo o una reserva sin respaldo.
--   * El libro de movimientos (ledger_entries) es solo de inserción y tiene unicidad por
--     (apuesta, tipo): es físicamente imposible cobrar o pagar dos veces la misma apuesta.

CREATE TABLE players (
  id                    text PRIMARY KEY,
  currency              char(3) NOT NULL,
  -- balance: dinero del jugador (ya descontados los cobros confirmados).
  -- reserved: parte del balance retenida por apuestas aceptadas y aún no cobradas (debit).
  -- disponible = balance - reserved
  balance               numeric(18,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  reserved              numeric(18,2) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  CONSTRAINT reserved_within_balance CHECK (reserved <= balance),

  -- Estado de riesgo (se recalcula en cada solicitud, bajo el bloqueo de la fila).
  risk_level            text NOT NULL DEFAULT 'LOW' CHECK (risk_level IN ('LOW','MEDIUM','HIGH','BLOCKED')),
  risk_score            integer NOT NULL DEFAULT 0,
  risk_signals          jsonb NOT NULL DEFAULT '[]'::jsonb,

  -- Contadores para señales de comportamiento (evitan escanear el historial en el camino caliente).
  requests_analyzed     bigint NOT NULL DEFAULT 0,
  accepted_count        bigint NOT NULL DEFAULT 0,
  rejected_count        bigint NOT NULL DEFAULT 0,
  accepted_stake_sum    numeric(18,2) NOT NULL DEFAULT 0,
  settled_count         integer NOT NULL DEFAULT 0,
  won_count             integer NOT NULL DEFAULT 0,
  settled_stake_sum     numeric(18,2) NOT NULL DEFAULT 0,
  settled_paid_sum      numeric(18,2) NOT NULL DEFAULT 0,

  -- Velocidad: contador por ventanas de 60 s (ventana actual y anterior) para estimar
  -- apuestas por minuto con una ventana deslizante sin consultar el historial.
  velocity_window       bigint NOT NULL DEFAULT 0,
  velocity_cur          integer NOT NULL DEFAULT 0,
  velocity_prev         integer NOT NULL DEFAULT 0,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX players_risk_level_idx ON players (risk_level, updated_at DESC);

CREATE TABLE bets (
  reserve_id        text PRIMARY KEY,                 -- clave natural = clave de idempotencia
  player_id         text NOT NULL REFERENCES players (id),
  currency          char(3) NOT NULL,
  stake             numeric(18,2) NOT NULL CHECK (stake > 0),
  potential_payout  numeric(18,2) NOT NULL CHECK (potential_payout > 0),
  selections        jsonb NOT NULL,
  state             text NOT NULL CHECK (state IN ('RESERVED','DEBITED','SETTLED','CANCELLED','REJECTED')),

  -- Decisión de riesgo (una por apuesta): sirve para explicar cualquier rechazo.
  decision          text NOT NULL CHECK (decision IN ('ACCEPTED','REJECTED')),
  risk_level        text NOT NULL,
  risk_score        integer NOT NULL,
  signals           jsonb NOT NULL DEFAULT '[]'::jsonb,
  reasons           jsonb NOT NULL DEFAULT '[]'::jsonb,
  rules_version     integer NOT NULL,
  timings           jsonb NOT NULL DEFAULT '{}'::jsonb,

  exposure_shard    smallint,                          -- fila de exposición usada (para liberarla)
  exposure_amount   numeric(18,2) NOT NULL DEFAULT 0,  -- pérdida potencial comprometida por selección

  settle_result     text CHECK (settle_result IN ('WON','LOST')),
  settle_payout     numeric(18,2),

  created_at        timestamptz NOT NULL DEFAULT now(),
  debited_at        timestamptz,
  settled_at        timestamptz,
  cancelled_at      timestamptz
);
CREATE INDEX bets_player_created_idx ON bets (player_id, created_at DESC);
CREATE INDEX bets_created_idx ON bets (created_at DESC);
CREATE INDEX bets_decision_created_idx ON bets (decision, created_at DESC);

-- Libro de movimientos: solo inserciones.
--   RESERVE : retiene el stake                 (reserved +stake)
--   DEBIT   : confirma el cobro                (balance -stake, reserved -stake)
--   RELEASE : cancelación antes del cobro      (reserved -stake)
--   REFUND  : cancelación después del cobro    (balance +stake)
--   PAYOUT  : pago de una apuesta ganadora     (balance +payout)
--   DEPOSIT : saldo inicial simulado
-- Invariante verificable: balance = sum(balance_delta) y reserved = sum(reserved_delta).
CREATE TABLE ledger_entries (
  id             bigserial PRIMARY KEY,
  player_id      text NOT NULL REFERENCES players (id),
  bet_id         text REFERENCES bets (reserve_id),
  type           text NOT NULL CHECK (type IN ('DEPOSIT','RESERVE','DEBIT','RELEASE','REFUND','PAYOUT')),
  balance_delta  numeric(18,2) NOT NULL,
  reserved_delta numeric(18,2) NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ledger_one_per_bet_and_type ON ledger_entries (bet_id, type) WHERE bet_id IS NOT NULL;
CREATE INDEX ledger_player_idx ON ledger_entries (player_id, id);

-- Resultados que llegan antes de que el cobro esté confirmado (o antes de la propia apuesta).
-- Se guardan de forma durable y se aplican cuando llega el debit.
CREATE TABLE pending_settlements (
  reserve_id   text PRIMARY KEY,
  result       text NOT NULL CHECK (result IN ('WON','LOST')),
  payout       numeric(18,2),
  received_at  timestamptz NOT NULL DEFAULT now()
);

-- Exposición de la casa por evento y mercado, repartida en shards.
-- Un solo contador por mercado serializaría todas las apuestas de un partido grande sobre una
-- fila caliente. Con S shards cada uno recibe un presupuesto exposureLimit / S: la suma nunca
-- supera el tope (puede rechazar un poco antes, nunca después).
CREATE TABLE exposure (
  event_id   text NOT NULL,
  market     text NOT NULL,
  shard      smallint NOT NULL,
  liability  numeric(18,2) NOT NULL DEFAULT 0 CHECK (liability >= 0),
  PRIMARY KEY (event_id, market, shard)
);

-- Reglas de riesgo vigentes (una sola fila) e historial de cambios.
CREATE TABLE risk_rules (
  id          integer PRIMARY KEY CHECK (id = 1),
  version     integer NOT NULL,
  config      jsonb NOT NULL,
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rule_changes (
  id          bigserial PRIMARY KEY,
  version     integer NOT NULL UNIQUE,
  changed_by  text NOT NULL,
  note        text,
  previous    jsonb,
  new_config  jsonb NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now()
);
