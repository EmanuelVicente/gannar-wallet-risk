-- Control del simulador de actividad lanzado desde el back office.
-- El estado vive en la base (no en memoria) porque hay varias instancias de la API detrás del
-- balanceador: cualquiera puede recibir "detener" o "estado" aunque la corrida esté en otra.
CREATE TABLE simulator_runs (
  id              bigserial PRIMARY KEY,
  params          jsonb NOT NULL,
  stats           jsonb NOT NULL DEFAULT '{}'::jsonb,
  stop_requested  boolean NOT NULL DEFAULT false,
  started_at      timestamptz NOT NULL DEFAULT now(),
  -- Latido: si la instancia que ejecuta la corrida muere, el latido envejece y la corrida
  -- deja de considerarse activa.
  heartbeat_at    timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz,
  error           text
);
