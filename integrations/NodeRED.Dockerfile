FROM node:22-alpine
USER root
WORKDIR /opt/riegoguard
RUN mkdir -p /data && chown node:node /data /opt/riegoguard
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node integrations/package.json integrations/package-lock.json ./integrations/
RUN npm ci --prefix integrations --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node app ./app
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node index.html settings.js ./
RUN node scripts/generar-flujo.js
USER node
CMD ["node","node_modules/node-red/red.js","--userDir","/data","--settings","/opt/riegoguard/settings.js","/opt/riegoguard/flows.json"]
