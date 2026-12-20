# syntax=docker/dockerfile:1
FROM oven/bun:1.4-slim

WORKDIR /app

# Install dependencies first for better layer caching
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile || bun install

# Application source
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY public ./public
COPY docs ./docs

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV DB_PATH=/app/data/app.db
ENV ADMIN_EMAIL=admin@example.com
ENV ADMIN_PASSWORD=ChangeMe!12345

VOLUME ["/app/data"]
EXPOSE 3000

# First start: download open data, create DB, train and approve models. Later starts skip setup.
CMD ["sh", "-c", "[ -f /app/data/app.db ] || (bun run fetch-data && bun run seed); exec bun run start"]
