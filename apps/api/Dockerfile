# API de la billetera. Imagen final: solo node + un archivo empaquetado (esbuild) + migraciones.
# Se construye desde la raíz del repo:  docker build -f apps/api/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/simulator/package.json apps/simulator/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=@gannar/api --include-workspace-root --ignore-scripts
COPY packages packages
COPY apps/api apps/api
COPY apps/simulator apps/simulator
RUN npm run build -w @gannar/api

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=4000 MIGRATIONS_DIR=/app/migrations
COPY --from=build /app/apps/api/dist ./dist
COPY db/migrations ./migrations
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.cjs"]
