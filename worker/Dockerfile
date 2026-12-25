# Charsi Discord gateway worker. Node 22 (global WebSocket, no
# discord.js — the repo's Discord layer is plain fetch).
FROM node:22-slim
WORKDIR /app
# The repo root is the build context (see README): package.json and
# the lockfile come from the repo, then the whole tree, so the worker
# can import src/lib/*. tsx runs it directly — no build step.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
# tsx is a devDependency, so install it for the runtime entrypoint.
RUN npm install --no-save --ignore-scripts tsx
CMD ["npx", "tsx", "worker/discord-gateway.ts"]
