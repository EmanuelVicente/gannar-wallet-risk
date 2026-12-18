# Uso de IA

> Borrador honesto del uso de IA en este proyecto. Está escrito a partir del historial real de la sesión de trabajo; conviene que la persona que presenta la prueba lo revise y agregue su propia experiencia.

## Herramientas

| Herramienta | Para qué |
|---|---|
| **Cursor (modo Agent) con Claude Sonnet 5.5** | Planificación, diseño, escritura de casi todo el código, tests, scripts de carga, CDK y documentación. |
| **Navegador integrado de Cursor (CDP)** | Leer el sitio de GANNAR (colores, tipografía, radios) y revisar visualmente el front y el back office con capturas. |
| **k6, PostgreSQL 16, vitest, tsc, ESLint** | Verificación: la IA propone, estas herramientas deciden. |

Quién hizo qué: el enunciado, el plan de fases, las decisiones de alcance (desplegar en AWS real, explicar cada decisión, tomar la marca del sitio de GANNAR) y la aprobación de cada paso fueron de la persona que presenta la prueba. La escritura del código la hizo el asistente; la persona puede auditar todo el historial de commits y la transcripción de la sesión.

## Cómo se trabajó

1. **Primero un plan**, antes de código: se pidió "armar un plan paso a paso entendiendo qué estamos haciendo" y se acordó una división en fases (esquema y dinero → motor de riesgo → API → simulador → front → carga → AWS → entregables). Esto evitó empezar por la interfaz y dejar el dinero para el final, que es donde está el 25 % de la nota.
2. **Diseño del dinero antes que todo lo demás**: se decidió la máquina de estados, los bloqueos y las restricciones de la base antes de escribir endpoints.
3. **Cada fase terminaba con evidencia**: tests en verde, o una medición, antes de pasar a la siguiente.

## Prompts que resultaron útiles

Los dos prompts que condujeron el trabajo (el segundo se escribió en inglés; aquí traducido):

- *"Tengo este enunciado, me gustaría que armemos un plan para hacerlo paso a paso entendiendo qué estamos haciendo."* Produjo un plan con fases y criterios de aceptación en lugar de un volcado de código, más tres preguntas de alcance (desplegar en AWS real, que el asistente escriba el código y explique cada decisión, y tomar la marca del sitio de GANNAR).
- *"Implementá el plan tal como está especificado, sin editar el archivo del plan; las tareas ya están creadas, marcalas en curso a medida que avanzás y no pares hasta completarlas todas."* Mantuvo el trabajo ordenado por fases con una lista de tareas visible.

Lo que hizo útil al plan, y que se aplicó fase por fase: **definir el dinero antes que la interfaz** (máquina de estados, bloqueos y restricciones de la base antes de los endpoints); **escribir la prueba que falsaría cada garantía** ("50 `debit` idénticos en paralelo", "100 reservas del mismo jugador con fondos para 20") y no solo el caso feliz; y **medir antes de afirmar** (la comparación 1 contra 8 shards de exposición).

## Respuestas de la IA que se descartaron o corrigieron

| Qué propuso la IA | Por qué se descartó o corrigió |
|---|---|
| Calibración inicial de la señal de velocidad alta en +4 puntos | Un bot con velocidad alta sola quedaba en nivel **Medio** (4 < 6) y no se restringía. Se subió a +6 para que llegue a **Alto**, y se actualizó el test. Las reglas ya guardadas en las bases de desarrollo quedaron con el valor viejo y hubo que reiniciarlas (la configuración guardada manda sobre el valor por defecto). |
| Un test de "reglas editables" que bajaba el monto máximo del nivel Bajo por debajo del Medio | La validación de la configuración (Bajo ≥ Medio ≥ Alto) lo rechazó correctamente; el error estaba en el test, no en el código. Se corrigió el test (se bajan los dos niveles). |
| Test de "fondos insuficientes" con un monto que sí cabía en el saldo | El caso no probaba lo que decía. Se corrigió el monto para que supere el disponible. |
| Aserción del test de combinadas sobre la exposición | Contaba mal lo que debía quedar en cero. Se reescribió para comprobar que la suma de exposición del mercado "libre" es 0 y que las 20 combinadas fueron rechazadas. |
| Empaquetar la API como módulo ES con esbuild | Se evitó por los problemas conocidos de mezclar ESM con dependencias CommonJS: se construyó un único `server.cjs`, probado con un arranque real y usado luego en el Dockerfile. |
| Un campo de log llamado `level` con el nivel de riesgo | Chocaba con el `level` numérico de pino y producía JSON con claves duplicadas. Se detectó **leyendo un log real de la prueba de carga** y se renombró a `riskLevel`. |
| Pasar flags a `npm run simulate -- --url …` | npm se quedaba con los flags. Se cambió el script raíz para llamar a `tsx` directamente. |
| Intentar raspar el sitio de GANNAR con `curl` / `WebFetch` | Bloqueado (403). Se usó el navegador integrado para leer los estilos calculados de la página real. |
| Publicar el repositorio público automáticamente | Se detuvo: publicar es una acción visible y no estaba autorizada. Quedó para aprobación explícita de la persona. |

## Cómo se verificó lo que escribió la IA

- **Tests de integración contra Postgres real, sin mocks** (55): flujo básico, rechazos con saldo intacto, 50 operaciones idénticas en paralelo, resultados fuera de orden, 100 reservas simultáneas del mismo jugador, mezcla aleatoria sobre muchos jugadores, exposición bajo concurrencia, reglas editables y propagación entre instancias, unicidad por diseño (la base se niega a duplicar un cobro o dejar saldo negativo aunque la lógica fallara).
- **`load/verify.sql`**: 7 invariantes de dinero sobre la base **después de cada carga**; falla si hay una sola violación. Se ejecutó tras cada corrida (la principal, el estrés, la caída de instancia con `kill -9` y la ráfaga de 20 000 resultados): 0 violaciones.
- **Mediciones con k6** de p50/p95/p99 por operación, con umbrales que hacen fallar la corrida si el p99 supera 300 ms o hay un error.
- **Revisión visual con capturas** del front y del back office: apuesta, rechazo, simulador, filtros, edición de reglas con diff e historial, y el modal que explica una decisión.
- **Lectura del código generado**, en particular las sentencias SQL con CTE y el orden de bloqueo (apuesta → jugador → exposición), que es donde un error silencioso sería más costoso.
- **Lo que no se pudo verificar**, dicho explícitamente: `docker compose up` de punta a punta, el *failover* de RDS Multi-AZ, y una carga de 1 000 req/s en AWS (se midieron ~350 req/s desde un portátil). Lo que sí se verificó en la cuenta real: el despliegue, el flujo de la billetera con idempotencia y rechazo con saldo intacto, y la latencia medida por el ALB. El primer despliegue falló por detalles que `cdk synth` no detecta (descripciones de *security groups*, `HOSTNAME` de Next.js, región restringida por la organización); se corrigieron.

## Riesgos que se asumieron al usar IA, y cómo se mitigaron

- **Confianza excesiva en el código que "se ve bien".** Mitigación: las pruebas intentan romper cada garantía de dinero y la base misma las impone (CHECK, índices únicos).
- **Números inventados.** Ninguna cifra de rendimiento del README viene del asistente: todas salen de `load/results/`. Las cifras de costo de AWS son **estimaciones con precios públicos aproximados**, marcadas como tales.
- **Pérdida de la comprensión.** Por eso se pidió explicar cada decisión y sus alternativas; el README las documenta para poder defenderlas.
