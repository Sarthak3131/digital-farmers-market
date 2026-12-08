# TerraFresh Installation and Deployment

[Back to the project README](../README.md) · [Architecture](ARCHITECTURE.md)

## Requirements

- **Node.js:** `^20.19.0` or `>=22.12.0`. Use a supported Node.js 22 or 24 LTS release.
- **npm:** Use the npm version bundled with the selected Node.js release.
- **MongoDB:** Local single-node replica set (`--replSet rs0`) or MongoDB Atlas replica set. Transactions require replica-set support.

## Local Development

Clone the repository, then use two separate terminals from the repository root.

### Terminal 1: Backend

```powershell
cd backend
npm ci
Copy-Item .env.example .env
# Configure backend/.env with a replica-set MONGO_URI and JWT_SECRET.
npm run dev
```

The backend listens at `http://localhost:5000` by default; health check: `http://localhost:5000/api/health`.

### Terminal 2: Frontend

The frontend folder is named `frontent` in this repository.

```powershell
cd frontent
npm ci
Copy-Item .env.example .env
# Set VITE_API_URL and VITE_SOCKET_URL to the local backend.
npm run dev
```

The Vite development server listens at `http://localhost:5173`.

On macOS/Linux, use `cp .env.example .env` instead of `Copy-Item`.

### Optional Local Data and Admin Setup

Run from the `backend` directory:

```powershell
npm run seed
npm run provision-admin
```

See the [admin provisioning guide](admin_provisioning.md) for the secure interactive CLI behavior.

## Environment Configuration

Never commit `.env` files, database credentials, JWT secrets, AWS keys, or deployment hook URLs. Keep secrets in the backend environment only. Vite embeds every `VITE_*` setting into public client code; never place credentials or private tokens in frontend variables.

### Backend (`backend/.env`)

| Variable | Purpose |
| :--- | :--- |
| `PORT` | Express and Socket.IO port; defaults to 5000. |
| `NODE_ENV` | Set to `production` for cloud deployment and replica-set topology validation. |
| `MONGO_URI` | MongoDB replica-set connection string. |
| `JWT_SECRET` | JWT signing secret; provide a strong private value. |
| `CLIENT_URL` | Allowed browser origin(s) for REST and Socket.IO CORS. |
| `PLATFORM_FEE` | Platform commission percentage; defaults to 2.5. This commission is tracked separately from the buyer payable total. |
| `KYC_STORAGE_BUCKET`, `KYC_STORAGE_REGION` | Private S3 bucket and region, when enabling KYC storage. |
| `KYC_STORAGE_ACCESS_KEY_ID`, `KYC_STORAGE_SECRET_ACCESS_KEY` | S3 credentials, when enabling KYC storage. |
| `KYC_SIGNED_URL_TTL_SECONDS` | Presigned document URL lifetime, clamped to 30–180 seconds. |

### Frontend (`frontent/.env`)

| Variable | Purpose |
| :--- | :--- |
| `VITE_API_URL` | Backend REST base URL (typically `http://localhost:5000/api` locally). |
| `VITE_SOCKET_URL` | Backend Socket.IO origin (typically `http://localhost:5000` locally). |
| `VITE_OWNER_NAME` | Optional public developer attribution in the footer. |
| `VITE_SUPPORT_EMAIL`, `VITE_SUPPORT_PHONE` | Optional public support contact details. |
| `VITE_PAYMENT_MODE` | Set to `demo`; online payment choices are simulations only. |
| `VITE_UPI_ID` | Not used in demo mode; no payable VPA is exposed. |

## Deployment

### Frontend: Vercel

Deploy from the `frontent/` project root. Vercel serves the Vite build output and the existing [`vercel.json`](../frontent/vercel.json) rewrites SPA routes to `index.html`. Set public `VITE_*` configuration in the Vercel project settings; do not put secrets there.

### Backend: Render Native Node (Primary)

Configure the Render service as follows:

- **Root Directory:** `backend`
- **Runtime:** Node
- **Build Command:** `npm ci --omit=dev`
- **Start Command:** `npm start`

The backend package defines `npm start` as `node server.js`. Configure the backend environment variables in Render, including `NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET`, and `CLIENT_URL`. MongoDB must support replica-set transactions. The current cloud demo intentionally omits S3 KYC credentials, so KYC uploads return HTTP 503. Render's free tier may have cold starts.

### Optional Docker Alternative

The [`backend/Dockerfile`](../backend/Dockerfile) is an optional container deployment route; it is not the primary Render deployment configuration described above.
