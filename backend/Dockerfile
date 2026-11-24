# ==============================================================================
# TerraFresh Backend - Production Multi-Stage Dockerfile
# Node.js 20 Alpine LTS | Non-root execution | Tini signal handling | Zero secrets
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Dependency Installation
# ------------------------------------------------------------------------------
FROM node:20-alpine AS dependencies

WORKDIR /app

# Copy dependency specifications
COPY package.json package-lock.json ./

# Install production dependencies deterministically
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ------------------------------------------------------------------------------
# Stage 2: Production Runtime
# ------------------------------------------------------------------------------
FROM node:20-alpine AS runner

# Install tini init process for proper signal forwarding and zombie reaping
RUN apk add --no-cache tini

WORKDIR /app

# Set production environment defaults
ENV NODE_ENV=production \
    PORT=5000

# Copy production node_modules from dependencies stage
COPY --from=dependencies /app/node_modules ./node_modules

# Copy application source code with non-root ownership
COPY --chown=node:node . .

# Remove any stray test files or local dot-env configs if copied
RUN rm -rf tests .env* 2>/dev/null || true

# Switch to standard non-root user provided by node alpine
USER node

# Expose internal API service port
EXPOSE 5000

# Container liveness check (uses Node's native fetch API, no curl/wget required)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || 5000) + '/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

# Use tini as PID 1 to gracefully forward SIGTERM and SIGINT to Node
ENTRYPOINT ["/sbin/tini", "--"]

# Launch application
CMD ["node", "server.js"]
