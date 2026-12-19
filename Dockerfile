# The server: API, indexer and keeper. (The Solana program in this repo is built separately.)
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY sdk/package.json sdk/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY sdk sdk
COPY server server
ENV NODE_ENV=production
CMD ["npm", "run", "server"]
