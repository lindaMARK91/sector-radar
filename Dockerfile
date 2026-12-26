FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data NODE_USE_ENV_PROXY=0
COPY package.json ./
COPY lib ./lib
COPY sources ./sources
COPY public ./public
COPY scripts ./scripts
COPY tools ./tools
COPY seed ./seed
COPY server.js ./
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
