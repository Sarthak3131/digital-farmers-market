# TerraFresh Backend API Service

Production-hardened REST and WebSocket service for the TerraFresh Digital Farmers Market platform.

---

## 1. Environment Configuration

The backend enforces strict boot-time validation via `config/validateEnv.js`.

| Variable | Description | Required in Production | Default / Notes |
| :--- | :--- | :--- | :--- |
| `PORT` | HTTP port the server listens on | Optional | `5000` |
| `NODE_ENV` | Environment mode (`development`, `production`, `test`) | Recommended | `development` |
| `MONGO_URI` | MongoDB connection connection string | **Yes** | e.g. `mongodb+srv://...` |
| `JWT_SECRET` | Secret key for signing and verifying JWT tokens | **Yes** (>= 32 chars in prod) | Disallows default placeholder in prod |
| `CLIENT_URL` | Allowed CORS frontend origin(s) (comma-separated) | **Yes** | Wildcard `*` prohibited in prod |

---

## 2. Local Development & Testing

```bash
# Install dependencies
npm install

# Run in development mode (hot reload via nodemon)
npm run dev

# Run automated test suite (34 tests across 9 suites)
npm test

# Seed database with initial sample data
npm run seed
```

---

## 3. Production Dockerization

The backend utilizes a production-grade multi-stage Dockerfile based on official LTS `node:20-alpine`:

- **Stage 1 (`dependencies`)**: Installs production-only dependencies deterministically using `npm ci --omit=dev --ignore-scripts`.
- **Stage 2 (`runner`)**: Minimal runtime footprint.
  - Installs `tini` as the container PID 1 init process for correct signal handling.
  - Drops root privileges and executes as the unprivileged `node` user (`UID 1000`).
  - Implements container-level `HEALTHCHECK` querying `/health` via Node.js native `fetch`.
  - Excludes source tests, development dependencies, and secrets via `.dockerignore`.

### Build & Run Commands

```bash
# Build production image
docker build -t terrafresh-backend:latest .

# Run container with environment configuration
docker run -d \
  --name terrafresh-backend \
  -p 5000:5000 \
  --env-file .env.production \
  --restart unless-stopped \
  terrafresh-backend:latest
```

---

## 4. Health & Readiness Endpoints

- **Liveness Probe**: `GET /health`
  - Purpose: Process alive verification for container orchestrators (Kubernetes / Docker healthcheck).
  - Response: `200 OK`
  ```json
  {
    "status": "ok",
    "uptime": 124.5,
    "timestamp": "2026-11-24T10:30:00.000Z"
  }
  ```
  - Independent of database state to avoid restarting processes during temporary network blips.

- **Readiness Probe**: `GET /api/health`
  - Purpose: Traffic routing readiness. Checks if MongoDB connection is established (`readyState === 1`).
  - Response:
    - If database connected: `200 OK` (`{ "status": "healthy", "database": "connected", "timestamp": "..." }`)
    - If database disconnected: `503 Service Unavailable` (`{ "status": "degraded", "database": "disconnected", "timestamp": "..." }`)

---

## 5. Graceful Shutdown

The application intercepts `SIGTERM` and `SIGINT` signals:

1. Closes the HTTP server to stop accepting new inbound connections.
2. Closes Socket.io WebSocket connections cleanly.
3. Allows in-flight HTTP requests to drain within a bounded 10-second window.
4. Closes the Mongoose / MongoDB connection gracefully.
5. Exits cleanly with status code `0`.
6. Enforces a 10-second hard fallback timeout to force exit if tasks hang.

---

## 6. Reverse Proxy & Network Safety

- `app.set("trust proxy", 1)` is enabled in `server.js` so `express-rate-limit` accurately inspects client IPs forwarded via `X-Forwarded-For` from reverse proxies (NGINX / Cloudflare).
- Admin notifications (such as new farmer KYC registrations) are strictly isolated to `io.to("admin_room")` and never broadcast to public or consumer sockets.
- Order cancellations and inventory rollbacks dynamically recalculate product statuses (`sold_out`, `low_stock`, or `available`) based on current physical stock thresholds.
