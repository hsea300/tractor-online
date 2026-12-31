FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json lan-host.js index.html styles.css app.js engine.js seats.js transport.js ice-config.js ai.js ai-worker.js ./
COPY vendor ./vendor
USER node
EXPOSE 8080
CMD ["node", "lan-host.js"]
