-- Verificación de consistencia del dinero. Se ejecuta DESPUÉS de una prueba de carga o de caídas:
--   psql "$DATABASE_URL" -f load/verify.sql
-- Cada fila es una garantía. `violations` debe ser 0 en todas; si no, el script devuelve error.

WITH checks AS (
  SELECT 'saldo_negativo_o_reserva_sin_respaldo' AS garantia, count(*) AS violations
    FROM players WHERE balance < 0 OR reserved < 0 OR reserved > balance

  UNION ALL
  -- balance = suma de movimientos y reserved = suma de reservas retenidas
  SELECT 'saldo_no_coincide_con_libro', count(*) FROM (
    SELECT p.id FROM players p
      LEFT JOIN ledger_entries l ON l.player_id = p.id
     GROUP BY p.id, p.balance, p.reserved
    HAVING p.balance <> COALESCE(sum(l.balance_delta), 0)
        OR p.reserved <> COALESCE(sum(l.reserved_delta), 0)
  ) x

  UNION ALL
  -- cobro o pago duplicado (además lo impide un índice único)
  SELECT 'movimiento_duplicado_por_apuesta', count(*) FROM (
    SELECT bet_id, type FROM ledger_entries WHERE bet_id IS NOT NULL GROUP BY bet_id, type HAVING count(*) > 1
  ) x

  UNION ALL
  -- una apuesta rechazada nunca mueve dinero
  SELECT 'rechazada_con_movimientos', count(*)
    FROM bets b JOIN ledger_entries l ON l.bet_id = b.reserve_id WHERE b.state = 'REJECTED'

  UNION ALL
  -- el estado de cada apuesta coincide con sus movimientos
  SELECT 'estado_inconsistente_con_libro', count(*) FROM (
    SELECT b.reserve_id
      FROM bets b
      LEFT JOIN LATERAL (
        SELECT
          count(*) FILTER (WHERE type = 'RESERVE') AS n_reserve,
          count(*) FILTER (WHERE type = 'DEBIT')   AS n_debit,
          count(*) FILTER (WHERE type = 'RELEASE') AS n_release,
          count(*) FILTER (WHERE type = 'REFUND')  AS n_refund
        FROM ledger_entries WHERE bet_id = b.reserve_id
      ) l ON true
     WHERE (b.state = 'RESERVED'  AND NOT (l.n_reserve = 1 AND l.n_debit = 0 AND l.n_release = 0 AND l.n_refund = 0))
        OR (b.state = 'DEBITED'   AND NOT (l.n_reserve = 1 AND l.n_debit = 1 AND l.n_release = 0 AND l.n_refund = 0))
        OR (b.state = 'SETTLED'   AND NOT (l.n_reserve = 1 AND l.n_debit = 1 AND l.n_release = 0 AND l.n_refund = 0))
        OR (b.state = 'CANCELLED' AND NOT (l.n_reserve = 1 AND l.n_release + l.n_refund = 1 AND (l.n_release = 1) = (l.n_debit = 0)))
  ) x

  UNION ALL
  -- la exposición registrada coincide con lo que suman las apuestas abiertas
  SELECT 'exposicion_no_coincide_con_apuestas_abiertas', count(*) FROM (
    SELECT e.event_id
      FROM exposure e
      LEFT JOIN (
        SELECT s ->> 'eventId' AS event_id, s ->> 'market' AS market, b.exposure_shard AS shard,
               sum(b.exposure_amount) AS expected
          FROM bets b, jsonb_array_elements(b.selections) s
         WHERE b.state IN ('RESERVED', 'DEBITED')
         GROUP BY 1, 2, 3
      ) x ON x.event_id = e.event_id AND x.market = e.market AND x.shard = e.shard
     WHERE e.liability <> COALESCE(x.expected, 0)
  ) x

  UNION ALL
  -- la exposición nunca supera el tope vigente por mercado (suma de shards)
  SELECT 'exposicion_supera_tope', count(*) FROM (
    SELECT event_id, market
      FROM exposure
     GROUP BY event_id, market
    HAVING sum(liability) > (SELECT (config ->> 'exposureLimitPerMarket')::numeric FROM risk_rules WHERE id = 1)
  ) x
)
SELECT garantia, violations, CASE WHEN violations = 0 THEN 'OK' ELSE 'FALLA' END AS resultado FROM checks;

-- Falla (código de salida distinto de 0) si alguna garantía se rompió.
DO $$
DECLARE broken int;
BEGIN
  SELECT count(*) INTO broken FROM (
    SELECT 1 FROM players WHERE balance < 0 OR reserved < 0 OR reserved > balance
    UNION ALL
    SELECT 1 FROM (SELECT bet_id, type FROM ledger_entries WHERE bet_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1) d
    UNION ALL
    SELECT 1 FROM (
      SELECT p.id FROM players p LEFT JOIN ledger_entries l ON l.player_id = p.id
       GROUP BY p.id, p.balance, p.reserved
      HAVING p.balance <> COALESCE(sum(l.balance_delta), 0) OR p.reserved <> COALESCE(sum(l.reserved_delta), 0)
    ) m
  ) z;
  IF broken > 0 THEN RAISE EXCEPTION 'Consistencia rota: % violaciones (ver tabla anterior)', broken; END IF;
END $$;
