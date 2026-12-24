FROM node:22.12.0-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data VAULT_ROOT=/srv/vault LAYER_ROOT=/srv/layers EVIDENCE_DIR=/evidence PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
    && apt-get purge -y python3 make g++ && apt-get autoremove -y
COPY src ./src
COPY public ./public
COPY datasets ./datasets
RUN mkdir -p /data /srv/vault /srv/layers /evidence && chown node:node /data /srv/vault /srv/layers /evidence
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
