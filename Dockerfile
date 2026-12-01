# One container serves the pages and the realtime channel on a single port.
# HTTPS is added by whatever sits in front of it (see docker-compose.yml).

# ── build: install everything, build the front end ──
FROM node:24-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.32.1
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
# Leave only what the server needs at run time.
RUN pnpm prune --prod

# ── run: Node executes the TypeScript sources directly, there is no compile step ──
FROM node:24-slim
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json show.config.ts ./
COPY shared ./shared
COPY server ./server
# The state snapshot lives here; mount a volume so it survives a restart.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/index.ts"]
