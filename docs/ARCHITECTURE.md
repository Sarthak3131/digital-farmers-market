# TerraFresh Architecture

[Back to the project README](../README.md)

## System Architecture

```mermaid
flowchart TB
  subgraph Clients["Browser Clients (Role-Guarded SPA)"]
    C["Consumer Portal<br/>(/consumer/*)"]
    F["Farmer Portal<br/>(/farmer/*)"]
    A["Admin Command Center<br/>(/admin/*)"]
  end

  subgraph Vercel["Vercel Frontend Hosting"]
    SPA["React 19 + Vite 7 SPA<br/>(frontent/vercel.json SPA Rewrite)"]
    CFG["Public platformConfig.js<br/>(VITE_* Build-Time Config)"]
    SPA --- CFG
  end

  subgraph Render["Render Backend Service (Node.js ESM + Express 4)"]
    direction TB
    SEC["Security Layer<br/>Explicit CORS · Rate Limiters · mongoSanitize · JWT + RBAC"]
    REST["REST Controllers<br/>Auth · Products · Orders · Auctions · Farmer · Admin"]
    WS["Socket.IO 4.8 Server<br/>JWT Handshake · user_* / admin_room / farmer_room / auctionId"]
    REC["Lifecycle & Recovery<br/>Startup Stock/KYC Recovery · Periodic Sweeps · Graceful Shutdown"]
    SEC --> REST
    REST --> WS
    REST --> REC
  end

  subgraph Data["Persistence & External Services"]
    MDB[("MongoDB Atlas Replica Set<br/>ACID Multi-Doc Transactions")]
    S3[("Private AWS S3 Bucket<br/>ap-south-1 KYC Storage<br/>Disabled in Cloud Demo")]
    EXT["Open-Meteo &amp; Nominatim<br/>Client Weather / Reverse Geocoding"]
  end

  C & F & A --> SPA
  SPA -- "HTTPS REST (/api/*)" --> SEC
  SPA -- "WSS (Socket.IO)" --> WS
  SPA -. "Client Geo / Weather" .-> EXT
  REST -- "Mongoose 9 + Sessions" --> MDB
  REC -- "Resumable Recovery" --> MDB
  REST -. "Presigned URLs (When Configured)" .-> S3
  REC -. "Orphan / Deletion Cleanup" .-> S3
```

## Order, Payment, Fulfillment, and Cancellation Workflow

```mermaid
flowchart LR
  Submit["1. Checkout Submit<br/>(submitLockRef Guard)"] --> Create["2. POST /api/orders<br/>Transactional Stock Deduct + Server Pricing"]
  Create -- "408 / 502 / 504 / Network Drop" --> Timeout["ambiguous_timeout<br/>Lock Retry + Link to My Orders"]
  Create -- "400 / 409 / 429 / 500 / 503" --> Unlock["Alert Error + Unlock Retry"]
  Create -- "201 Created (COD)" --> COD["Order Placed (COD)<br/>paymentStatus: pending"]
  Create -- "201 Created (Online)" --> Confirm["3. POST /api/orders/:id/confirm-payment<br/>Atomic $expr Method Allowlist + Pending Check"]
  Confirm -- "200 OK" --> Paid["online_confirmed<br/>paymentStatus: completed<br/>gateway: MOCK_PAYMENT_GATEWAY<br/>isSimulatedPayment: true"]
  Confirm -- "4xx / 5xx / Incomplete" --> Pending["online_pending<br/>Order Saved · Confirmation Pending"]
  Paid & COD --> Fulfill["4. PUT /api/orders/:id/fulfillment<br/>Per-Seller Item Progression"]
  Paid & COD --> Cancel["5. PUT /api/orders/:id/cancel<br/>Replica-Set Tx + StockRestorationLedger"]
  Cancel -- "Post-Lock paymentStatus === completed" --> Refund["paymentStatus: refunded<br/>Stock Restored Once"]
  Cancel -- "Unpaid Online / COD" --> Cancelled["status: cancelled<br/>Stock Restored Once"]
```

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | React 19, Vite 7, React Router v7, Axios, Socket.IO Client 4.8 |
| UI and reporting | Tailwind CSS 4, Framer Motion 12, Lucide React, Recharts 3, jsPDF 3, jspdf-autotable 5 |
| Backend | Node.js ESM, Express 4.19, Socket.IO 4.8, dotenv |
| Data and integrity | MongoDB replica set with Mongoose 9, multi-document transactions, `StockRestorationLedger` |
| Security | JWT, bcryptjs, mongoSanitize, sliding-window rate limiting, multer, file-type |
| Optional object storage | AWS S3 SDK and presigned URLs for private KYC documents when configured |
| Hosting | Vercel frontend; Render native Node backend (optional Docker alternative) |

## Engineering Highlights

| Area | Implemented behavior |
| :--- | :--- |
| RBAC | Public registration permits consumers and unverified farmers only; JWT middleware checks active status and role. Admins are provisioned only through the masked CLI. |
| Authoritative pricing | Backend reloads product prices and computes GST (5%), delivery (₹40 below ₹500; free at ₹500+), and a separately tracked 2.5% platform commission. The commission is excluded from the buyer payable total. |
| Inventory integrity | Transactional stock deduction and crash-safe cancellation use atomic stock conditions and a durable per-item ledger to prevent duplicate restoration. |
| Multi-seller fulfillment | Each order item has its own seller and fulfillment state; the parent order status is derived from its items. |
| Simulated payment | Atomic confirmation validates ownership, allowed method, and order state. Server-side values identify simulated payments; client-supplied gateway flags are ignored. |
| Payment/cancellation races | Transactional cancellation and conditional payment writes prevent stale confirmations and set refunded state when confirmation wins the race. |
| Failure recovery | Checkout locks rapid duplicate submissions and presents distinct ambiguous-timeout and pending-confirmation recovery states. |
| Platform configuration | Public configuration validates support contacts and forces UPI identifiers off in demo mode. |
| Invoices | Validated INR totals are rendered as itemized PDFs and simulated online orders are labeled accordingly. |
| Health and recovery | Startup checks replica-set support; bounded cleanup/recovery sweeps, health probes, and graceful shutdown support operations. |

Implementation references: [`orderController.js`](../backend/controllers/orderController.js), [`StockRestorationLedger.js`](../backend/models/StockRestorationLedger.js), [`platformConfig.js`](../frontent/src/config/platformConfig.js), and [`server.js`](../backend/server.js).

## Database Design

The application defines 11 Mongoose models under [`backend/models/`](../backend/models/):

| Model | Purpose |
| :--- | :--- |
| `User` | Consumer, farmer, and admin accounts; active, verification, KYC, deletion-recovery, and farmer profile state. |
| `Product` | Seller-owned produce listings, price, stock, category, availability, and search indexes. |
| `Order` | Buyer, seller-specific items and fulfillment, subtotal, tax, delivery, platform fee, payable total, payment state, and recovery lease fields. |
| `StockRestorationLedger` | Unique per-item cancellation restoration keys and durable restoration state. |
| `Auction` | Live lots, prices, bidder, schedule, and status. |
| `Bid` | Immutable auction bid records. |
| `KycApplication` | Farmer application details, opaque storage keys, document metadata, and review history. |
| `KycCleanupTask` | Deferred S3 object deletion recovery tasks. |
| `Dispute` | Consumer-seller dispute and resolution state. |
| `Notification` | User-targeted and administrator notifications. |
| `SystemConfig` | Runtime platform settings, including platform fee and registration controls. |

## Security and Data Integrity

- Passwords use bcrypt; JWT authentication checks account activity on HTTP and Socket.IO requests. The frontend session epoch guard prevents stale responses from overwriting newer sessions.
- [`mongoSanitize.js`](../backend/middleware/mongoSanitize.js) removes `$`-prefixed operators and dotted keys from request input.
- [`rateLimiter.js`](../backend/middleware/rateLimiter.js) applies endpoint-specific sliding-window limits and standard rate-limit headers.
- [`server.js`](../backend/server.js) applies an explicit `CLIENT_URL` origin policy to Express and Socket.IO.
- [`kycUpload.js`](../backend/middleware/kycUpload.js) checks JPEG, PNG, and PDF magic bytes and caps uploads at 5 MB. Private objects use opaque keys and short-lived presigned URLs when storage is configured.

## Demo and Deployment Boundaries

- Online checkout (`UPI`, cards, and net banking) is simulated using `MOCK_PAYMENT_GATEWAY`; no real money moves and no payable UPI VPA or QR is exposed.
- Cloud KYC document uploads are disabled because AWS S3 storage credentials are intentionally not configured; upload requests return HTTP 503.
- Real payment webhooks, production S3 KYC storage, server-side order idempotency keys, and automated email/SMS notifications are not active.
- The Render free-tier service may have cold-start latency.
