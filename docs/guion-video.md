# Guion del video (máximo 5 minutos)

Preparación: base limpia con el servicio corriendo (`docker compose up` o la URL pública), una pestaña con el front (`/`), otra con el back office (`/backoffice`) y una terminal con los resultados de `load/results/`. Jugador de la demo: dejar el que genera el front (saldo inicial 1 000,00).

| Tiempo | Qué se muestra | Qué se dice |
|---|---|---|
| 0:00 – 0:20 | Portada del front con la marca GANNAR y el diagrama 2 en una ventana aparte | "Es una billetera con gestión de riesgo para apuestas: decide en milisegundos si acepta una apuesta y mantiene el saldo correcto aunque haya reintentos, resultados desordenados o se caiga una instancia." |
| 0:20 – 1:10 | **Apuesta desde el front.** Elegir *Boca – River*, tocar dos cuotas, monto 20, Apostar. Mostrar la tarjeta de respuesta (Aceptada, nivel Bajo) y el saldo 1 000 → 980. Pulsar **"Reenviar ×10 en paralelo"** | "Se reserva y se cobra una vez. Reenvío la misma solicitud diez veces a la vez, como haría el proveedor tras un timeout: todas devuelven la misma decisión y el saldo sigue en 980. La clave de idempotencia es el `reserveId`." |
| 1:10 – 1:50 | **Rechazo con saldo intacto.** Monto 600, Apostar. Mostrar el motivo "Monto sobre el límite" y la leyenda "saldo intacto". Señalar el saldo sin cambios | "Rechazada: 600 supera el máximo del nivel Bajo, que es 500. Un rechazo no mueve dinero: el saldo es el mismo antes y después, y eso se verifica con una consulta SQL después de cada carga." |
| 1:50 – 2:50 | **Simulador.** En el back office → Resumen → *Iniciar simulación* (60 jugadores, 25 apuestas/s). Mostrar intentos, aceptadas, rechazadas, reintentos, duplicados y "resultado antes del cobro". Pasar a Jugadores y filtrar por nivel Alto | "El simulador hace de proveedor: reintentos a los 2 segundos, duplicados después de la respuesta y resultados que llegan antes del cobro. Hay perfiles de bots, jugadores que aciertan de forma anómala y apuestas muy riesgosas." |
| 2:50 – 3:40 | **El back office explica el riesgo.** Decisiones → solo rechazadas → clic en una fila. Leer el motivo, las señales con puntos, el nivel, la versión de reglas y "Sin movimientos" | "Cada decisión se puede explicar: qué señales sumaron, con qué puntaje, qué nivel resultó, qué límite se superó, con qué versión de reglas, y cuánto tardó cada etapa." |
| 3:40 – 4:15 | **Cambiar una regla sin desplegar.** Reglas e historial → bajar un umbral (por ejemplo, velocidad de alerta de 10 a 12), motivo, Guardar. Mostrar versión v2 y el diff en el historial | "El operador ajusta reglas, queda registrado quién, cuándo y qué cambió, y se aplica a todas las instancias en segundos, sin desplegar." |
| 4:15 – 5:00 | **Evidencia de carga** (terminal). Mostrar `load/results/main-1000rps.k6.txt` (p99 6,7 ms a 1 030 req/s), `failover-kill-instance.verify.txt` (7 garantías en OK tras `kill -9`) y el cierre con la comparación 1 shard vs 8 shards | "A mil solicitudes por segundo el p99 es de 7 milisegundos contra un objetivo de 300. Maté una instancia en plena carga: ningún cobro doble, ningún saldo negativo. Y medí por qué la exposición se reparte en ocho filas: con una sola, el p99 sube a 616 ms." |

Notas:

- Si el simulador ya corrió antes de grabar, el back office tendrá datos desde el inicio; igual conviene lanzarlo en cámara para mostrar los contadores en vivo.
- Mostrar el cierre con honestidad: las pruebas de carga se hicieron en una sola máquina y el despliegue en AWS depende de credenciales (ver README, "Qué falta").
