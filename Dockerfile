FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY backend ./backend
COPY frontend ./frontend
COPY ai ./ai
COPY scripts ./scripts
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
COPY --from=build /app/dist ./dist
RUN chmod -R a+rX /app/dist
USER node
EXPOSE 3000
CMD ["node","dist/backend/src/server.js"]
