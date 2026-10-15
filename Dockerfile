# ---------- Build stage: npm deps + native sqlite + next build ----------
FROM node:22-slim AS build
WORKDIR /app

# Toolchain dự phòng cho better-sqlite3 nếu không tải được prebuild
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
# fallback: nếu npm ci không chạy install-scripts/npm11 mặc định khép script → dùng toolchain build lại
RUN npm ci --no-audit --no-fund \
  || (npm install --no-audit --no-fund)
RUN node -e "require('better-sqlite3')" \
  || npm rebuild better-sqlite3 --build-from-source

COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---------- Runtime stage ----------
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3111 \
    HOSTNAME=0.0.0.0

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public

# Chạy root mặc định cho volume bind mount mượt; có thể override `user: 1000:1000` trong compose
EXPOSE 3111
CMD ["node", "server.js"]
