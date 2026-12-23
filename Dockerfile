FROM node:24-bookworm-slim AS tests
WORKDIR /app
COPY package.json *.mjs ./
COPY test/ ./test/
RUN node --test test/*.test.mjs

FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir -p /app/data && chown node:node /app/data
COPY --from=tests /app/*.mjs /app/package.json ./
USER node
ENV NODE_ENV=production B24_BIND=0.0.0.0 B24_PORT=18764 B24_DB=/app/data/events.sqlite
EXPOSE 18764
HEALTHCHECK --interval=30s --timeout=4s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:18764/healthz',{signal:AbortSignal.timeout(2500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","server.mjs"]
