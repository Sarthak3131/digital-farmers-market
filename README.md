<div align="center">

<img src="docs/assets/terrafresh-banner.svg" alt="TerraFresh — Digital Farmers Market" width="100%" />

<br />

<h1>TerraFresh — Digital Farmers Market</h1>

<p>
  <strong>Full-Stack Agritech Commerce &amp; Real-Time Produce Auction Platform</strong><br />
  Connecting producers directly with consumers through transactional inventory, live auctions, multi-seller fulfillment, and role-governed operations.
</p>

<p>
  <img src="https://img.shields.io/badge/React-19.2-15803d?style=for-the-badge&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/Vite-7.x-166534?style=for-the-badge&logo=vite&logoColor=white" alt="Vite 7" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4.x-047857?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" />
  <img src="https://img.shields.io/badge/Node.js-20.19%2B%20%7C%2022.12%2B-14532d?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 20.19+ or 22.12+" />
  <img src="https://img.shields.io/badge/Express-4.19-0f172a?style=for-the-badge&logo=express&logoColor=white" alt="Express 4" />
  <img src="https://img.shields.io/badge/MongoDB-Replica_Set-15803d?style=for-the-badge&logo=mongodb&logoColor=white" alt="MongoDB replica set" />
  <img src="https://img.shields.io/badge/Socket.IO-4.8-1e293b?style=for-the-badge&logo=socketdotio&logoColor=white" alt="Socket.IO 4" />
</p>

<p>
  <a href="https://terrafresh-frontend.vercel.app">Live Application</a>
  &nbsp;&middot;&nbsp;
  <a href="https://terrafresh-backend.onrender.com">Backend API</a>
  &nbsp;&middot;&nbsp;
  <a href="https://terrafresh-backend.onrender.com/api/health">API Health Probe</a>
  &nbsp;&middot;&nbsp;
  <a href="https://github.com/Sarthak3131/digital-farmers-market">GitHub Repository</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/admin_provisioning.md">Admin Provisioning Guide</a>
</p>

</div>

> **Demo notice:** UPI, card, and net-banking checkout are simulations only; no real payment, payable UPI VPA, or payment QR is provided. KYC document uploads are disabled in the current cloud deployment. See [Pricing and Demo Boundaries](#pricing-and-demo-boundaries).

## Table of Contents

- [Project Overview](#project-overview)
- [Platform Features](#platform-features)
- [Role-Based Portals](#role-based-portals)
- [Application Screenshots](#application-screenshots)
- [System Architecture](#system-architecture)
- [Technology Stack](#technology-stack)
- [Engineering Highlights](#engineering-highlights)
- [Pricing and Demo Boundaries](#pricing-and-demo-boundaries)
- [Testing and Verification](#testing-and-verification)
- [Known Limitations](#known-limitations)
- [Quick Start](#quick-start)
- [Documentation](#documentation)
- [Developer Information](#developer-information)
- [Acknowledgements and License](#acknowledgements-and-license)

## Project Overview

TerraFresh is a full-stack B2C/B2B agricultural marketplace built with the MERN stack and real-time WebSocket communication. Consumers browse and order produce, farmers manage inventory and fulfillment, and administrators oversee platform operations.

The application emphasizes transactional inventory, replica-set database transactions, crash-safe stock restoration, live auctions, multi-seller fulfillment, and role-isolated portals.

## Platform Features

- **Produce marketplace:** Search and browse ten product categories with stock availability and price sorting.
- **Live auctions:** Room-scoped Socket.IO bidding, real-time lot updates, and anti-shill controls.
- **Checkout and order recovery:** COD and clearly labeled simulated payments, duplicate-submit locking, pending-payment and ambiguous-timeout states, and PDF invoices.
- **Multi-seller fulfillment:** Independent per-item seller fulfillment with server-derived aggregate order status.
- **Farmer tools:** Inventory CRUD, analytics, fulfillment, auction management, and KYC review flow.
- **Administration:** User governance, KYC queue, dispute mediation, auction controls, runtime configuration, and health probes.

## Role-Based Portals

### Consumer (`/consumer/*`)

Marketplace search and categories; location/weather context; cart and delivery selection; auctions; order tracking and cancellation; invoice download; support links.

### Farmer (`/farmer/*`)

Dashboard and revenue analytics; produce inventory and stock controls; seller-specific order fulfillment; auctions; profile and KYC workflow; farmer input marketplace.

### Administrator (`/admin/*`)

Command center and revenue analytics; user activation/suspension; KYC review; emergency auction stop; dispute resolution; runtime platform configuration. Admin accounts are provisioned through the secure [CLI guide](docs/admin_provisioning.md), not public registration.

## Application Screenshots

> Captured from the TerraFresh frontend using isolated demo fixtures. No production customer data, credentials, tokens, or KYC documents are displayed.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/01-login-portals.png" alt="TerraFresh Role-Based Login Portals" width="100%" /><br />
      <strong>Role-Based Login Portals (<code>/</code>)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/02-consumer-home.png" alt="Consumer Homepage and Live Market Ticker" width="100%" /><br />
      <strong>Consumer Homepage &amp; Market Ticker (<code>/consumer/home</code>)</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/03-produce-marketplace.png" alt="Direct Produce Marketplace" width="100%" /><br />
      <strong>Produce Marketplace (<code>/consumer/products</code>)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/04-live-auctions.png" alt="Real-Time Produce Bidding Room" width="100%" /><br />
      <strong>Live Auctions (<code>/consumer/auctions/:id</code>)</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/05-demo-checkout.png" alt="Safe Demo Checkout and Non-Payable UPI Preview" width="100%" /><br />
      <strong>Demo Checkout (<code>/consumer/checkout</code>)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/06-consumer-orders-support.png" alt="Consumer Order History and Invoice Controls" width="100%" /><br />
      <strong>Orders &amp; Invoices (<code>/consumer/orders</code>)</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/07-farmer-dashboard.png" alt="Farmer Overview and 7-Day Revenue Trajectory" width="100%" /><br />
      <strong>Farmer Dashboard (<code>/farmer</code>)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/08-farmer-products.png" alt="Farmer Produce Inventory Management" width="100%" /><br />
      <strong>Farmer Inventory (<code>/farmer/products</code>)</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/09-farmer-orders.png" alt="Farmer Produce Orders and Independent Fulfillment" width="100%" /><br />
      <strong>Farmer Fulfillment (<code>/farmer/orders</code>)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/10-admin-dashboard.png" alt="Admin Command Center" width="100%" /><br />
      <strong>Admin Command Center (<code>/admin</code>)</strong>
    </td>
  </tr>
</table>

## System Architecture

```mermaid
flowchart TB
  subgraph Clients["Browser Clients (Role-Guarded SPA)"]
    C["Consumer Portal<br/>(/consumer/*)"]
    F["Farmer Portal<br/>(/farmer/*)"]
    A["Admin Command Center<br/>(/admin/*)"]
  end
  subgraph Hosting["Frontend and Backend Hosting"]
    SPA["React 19 + Vite 7 SPA<br/>Vercel"]
    API["Node.js + Express 4 API<br/>Render"]
    SPA --> API
  end
  subgraph Data["Persistence and Services"]
    MDB[("MongoDB Replica Set<br/>Mongoose 9 Transactions")]
    S3[("Private S3 KYC Storage<br/>Disabled in Cloud Demo")]
    EXT["Open-Meteo and Nominatim"]
  end
  C & F & A --> SPA
  API --> MDB
  API -. "When configured" .-> S3
  SPA -. "Weather and geocoding" .-> EXT
```

### Checkout and Recovery Flow

```mermaid
flowchart LR
  Submit["Checkout submit<br/>synchronous lock"] --> Create["POST /api/orders<br/>transactional stock + pricing"]
  Create -- "COD" --> COD["Order placed<br/>payment pending"]
  Create -- "Online demo" --> Confirm["POST /confirm-payment<br/>simulated gateway"]
  Confirm -- "Success" --> Paid["MOCK_PAYMENT_GATEWAY<br/>isSimulatedPayment"]
  Confirm -- "Failure" --> Pending["Order saved<br/>confirmation pending"]
  Create -- "Network timeout" --> Unclear["Status unclear<br/>check My Orders"]
  COD & Paid --> Fulfill["Per-seller item fulfillment"]
  COD & Paid --> Cancel["Transactional cancellation<br/>idempotent stock restoration"]
```

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | React 19, Vite 7, React Router v7, Axios, Socket.IO Client |
| UI and reporting | Tailwind CSS 4, Framer Motion, Recharts, Lucide React, jsPDF |
| Backend | Node.js ESM, Express 4, Socket.IO |
| Data | MongoDB replica set, Mongoose 9 |
| Deployment | Vercel frontend, Render native Node backend; optional Docker |

## Engineering Highlights

| Area | Implementation |
| :--- | :--- |
| Server-authoritative pricing | Backend reloads product prices and calculates tax, delivery, and separately tracked platform commission. |
| Inventory integrity | Atomic stock updates; transactional cancellation with durable per-item restoration ledger. |
| Auction concurrency | Room-scoped real-time bidding with optimistic concurrency and anti-shill checks. |
| Multi-seller orders | Independent seller fulfillment states and server-derived aggregate order state. |
| Payment lifecycle | Explicit demo gateway, atomic confirmation, race-safe cancellation, and recovery UI. |
| Access and security | JWT/RBAC, account-status checks, request sanitization, rate limits, explicit CORS, file validation. |
| Operational recovery | Replica-set startup guard, bounded recovery sweeps, health probes, and graceful shutdown. |

See [Architecture](docs/ARCHITECTURE.md) for diagrams, database design, security details, and implementation references.

## Pricing and Demo Boundaries

- Buyer payable amount = produce subtotal + 5% tax + delivery fee (`₹40` below `₹500`; free from `₹500`).
- The **2.5% platform commission is tracked separately and excluded from the buyer payable total**.
- Verified example: **₹100 + ₹40 delivery + ₹5 tax = ₹145 payable**.
- UPI, card, and net-banking flows are simulated; no real money is charged and no payable VPA/QR is provided.
- KYC document uploads are disabled in the current cloud deployment; unconfigured private S3 storage returns HTTP 503.

## Testing and Verification

Previously reported for deployment commit `86d515b` (not rerun for this documentation update):

- Backend regression suites: **64/64 passed**.
- Isolated local browser smoke checks: **15/15 passed**.
- Production smoke/deployment checks: **7/7 planned checks passed** for deployment and health readiness. The final production checkout check was a **preview only**, not a new order submission.

Details and scope caveats are in [Testing and Verification](docs/TESTING.md).

## Known Limitations

- Real payment gateway integration and webhook verification are not active.
- Cloud KYC uploads are disabled until private S3 configuration is provided.
- Render free-tier service may have cold-start latency.
- Server-side `Idempotency-Key` order deduplication is not implemented.
- Checkout product thumbnails may omit database items that expose only `images[]`.
- Existing frontend lint debt remains in untouched files.

## Quick Start

Use Node.js **`^20.19.0` or `>=22.12.0`**; a supported Node.js 22 or 24 LTS release is recommended. MongoDB must support replica-set transactions. Follow the [full installation guide](docs/INSTALLATION.md).

Run these commands in **two separate terminals**, from the repository root.

**Terminal 1 — backend**

```powershell
cd backend
npm ci
Copy-Item .env.example .env
# Configure backend/.env with local MongoDB replica-set URI and JWT secret.
npm run dev
```

**Terminal 2 — frontend**

```powershell
cd frontent
npm ci
Copy-Item .env.example .env
# Configure VITE_API_URL and VITE_SOCKET_URL for localhost:5000.
npm run dev
```

## Documentation

- [Architecture and engineering details](docs/ARCHITECTURE.md)
- [API reference](docs/API_REFERENCE.md)
- [Testing results and caveats](docs/TESTING.md)
- [Installation, configuration, and deployment](docs/INSTALLATION.md)
- [Admin provisioning guide](docs/admin_provisioning.md)

## Developer Information

**Sarthak Srivastava** — Full-Stack Software Engineer

- [GitHub](https://github.com/Sarthak3131)
- [LinkedIn](https://www.linkedin.com/in/sarthak300/)
- [Portfolio](https://sarthaksrivastava.netlify.app/)

## Acknowledgements and License

Built with React, Vite, Tailwind CSS, Express, Mongoose, Socket.IO, Recharts, Lucide React, and jsPDF. Weather and reverse-geocoding integrations use Open-Meteo and OpenStreetMap Nominatim.

**No explicit open-source license has been provided.**
