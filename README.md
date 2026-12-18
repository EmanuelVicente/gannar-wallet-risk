# GANNAR: billetera con gestión de riesgo

Servicio que decide en tiempo real si acepta una apuesta y mantiene consistentes los saldos simulados bajo carga y ante fallos.

> Documentación completa en construcción (se completa en la última fase).

## Desarrollo local

```bash
createdb gannar && createdb gannar_test           # o usar `docker compose up db`
cp .env.example .env
npm install
DATABASE_URL=postgres://localhost:5432/gannar npm run db:migrate
```
