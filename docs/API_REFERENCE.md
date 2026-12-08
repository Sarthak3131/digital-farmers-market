# TerraFresh API Reference

[Back to the project README](../README.md) · [Architecture](ARCHITECTURE.md)

The backend exposes a JSON REST API under `/api` and authenticated Socket.IO events. Except for public health probes, registration, login, and public catalog reads noted below, endpoints require a bearer JWT. Role and resource ownership checks apply to mutations.

## Health

| Method and path | Access | Notes |
| :--- | :--- | :--- |
| `GET /`, `GET /health`, `GET /api/health` | Public | Health/readiness status; returns 503 when the database is disconnected and reports transaction readiness/recovery status. |

## Authentication

| Method and path | Access | Notes |
| :--- | :--- | :--- |
| `POST /api/auth/register` | Public, rate-limited | Public role registration; admin signup is rejected. |
| `POST /api/auth/login` | Public, rate-limited | Creates an authenticated session. |
| `GET /api/auth/me` | JWT | Returns the authenticated user's profile. |

Admins are provisioned offline with `npm run provision-admin`; see the [admin provisioning guide](admin_provisioning.md).

## Products

| Method and path | Access |
| :--- | :--- |
| `GET /api/products`, `GET /api/products/:id` | Public read |
| `GET /api/products/my` | Authenticated farmer |
| `POST /api/products`, `PUT /api/products/:id`, `DELETE /api/products/:id` | Farmer/admin with ownership checks |

## Auctions

| Method and path | Access |
| :--- | :--- |
| `GET /api/auctions`, `GET /api/auctions/feed`, `GET /api/auctions/:id` | Public read |
| `GET /api/auctions/seller`, `POST /api/auctions/create` | Authenticated farmer/admin as applicable |
| `POST /api/auctions/bid` | JWT; anti-shill and bid rate-limiting checks |

## Orders and Payments

| Method and path | Access |
| :--- | :--- |
| `POST /api/orders` | JWT buyer; server validates product prices and computes order financials transactionally |
| `GET /api/orders/my`, `GET /api/orders/:id` | JWT; buyer/seller ownership checks |
| `GET /api/orders/farmer` | Authenticated farmer; seller-specific records |
| `PUT /api/orders/:id/fulfillment` | Authenticated farmer; own line items only |
| `PUT /api/orders/:id/status`, `PUT /api/orders/:id/cancel` | JWT with role and ownership checks |
| `POST /api/orders/:id/confirm-payment` | JWT buyer; demo-only simulated confirmation |
| `POST /api/orders/:id/recover-restoration`, `GET /api/orders` | Admin |

Pricing: the buyer payable total is subtotal + 5% tax + delivery (₹40 below ₹500; free from ₹500). The 2.5% platform commission is separately tracked and excluded from the buyer's total. For example, ₹100 + ₹40 delivery + ₹5 tax = ₹145 payable.

## Farmer Profile and KYC

| Method and path | Access |
| :--- | :--- |
| `GET/PUT /api/farmer/profile` | Authenticated farmer |
| `GET/POST /api/farmer/kyc` | Authenticated farmer; document validation and configured storage required |
| `GET /api/farmer/kyc/documents/:docId/access` | Authenticated farmer; access is controlled and time-limited |

KYC uploads are disabled in the current cloud demo and return HTTP 503 because private S3 storage credentials are not configured.

## Administration

The `/api/admin` router requires a JWT and the admin role.

| Methods and paths |
| :--- |
| `GET/PUT /api/admin/config`, `GET /api/admin/stats`, `GET /api/admin/revenue` |
| `GET /api/admin/users`, `PUT /api/admin/users/:id/status`, `DELETE /api/admin/users/:id` |
| `GET /api/admin/kyc*`, `PUT /api/admin/kyc/:applicationId/approve`, `PUT /api/admin/kyc/:applicationId/reject` |
| `GET/PUT /api/admin/disputes*`, `PUT /api/admin/auctions/:id/stop` |
| `GET/PUT /api/admin/notifications*` |

## Socket.IO

Connections authenticate with `socket.handshake.auth.token`. The server rejects unauthenticated or deactivated users. Personal rooms use `user_<id>`; role rooms include `admin_room` and `farmer_room`; auction updates use auction-specific rooms joined through `join_auction`.

Events include `new_order`, `order_status_updated`, `new_auction`, `new_bid`, `auction_update`, `farmer_verified`, and `admin_notification`.
