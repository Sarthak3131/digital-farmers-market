# TerraFresh Testing and Verification

[Back to the project README](../README.md) · [Architecture](ARCHITECTURE.md)

> These are previously reported verification results for deployment commit `86d515b`, not fresh test runs performed during this documentation update.

## Reported Results

- **Backend regression suites: 64/64 passed.**
  - 26/26 across `sec02_payment_lifecycle.test.js` (14 cases, including deterministic cancellation-wins/payment-wins concurrency scenarios) and `cancellation_replica_set.test.js` (12 transaction, lease-recovery, and idempotency cases).
  - 38/38 across `auth_session_reliability.test.js`, `d1c_reliability.test.js`, `farmer_analytics.test.js`, `pricing_consistency.test.js`, and `sec03_inventory.test.js`.
- **Isolated local browser smoke checks: 15/15 passed.** Previously exercised routing, payment demo messaging, checkout locking and failure states, COD, consumer/farmer order views, and invoice output. The checked invoice example was ₹100 subtotal + ₹40 delivery + ₹5 tax = ₹145.
- **Production smoke/deployment checks: 7/7 planned checks passed.** These covered deployed frontend/backend availability, `/api/health`, Atlas connectivity, replica-set transaction readiness, and preservation of existing order history and inventory. The final production checkout check was a **preview only**; it did not submit a new order.

## Verification Scope and Known Limitations

- This documentation change did not rerun application tests, browser checks, or production checks.
- Some integration suites require an external `MONGO_URI` or an active server on port 5000 and were unavailable in the previously reported offline environment: `admin_kyc_review`, `farmer_inventory_crud`, `farmer_kyc_ui`, `farmer_orders_fulfillment`, `farmer_profile_kyc`, `farmer_profile_ui`, `kyc_upload_submission`, `perf01_indexes`, `sec01_rate_limiting`, `sec04_socket_auth`, `sec05_farmer_authorization`, `sec06_cors`, `sec07_nosql_sanitization`, `sec08_rate_limiter_security`, `sec09_portal_role_and_provisioning`, `sec10_auction_privacy`, `step3_lifecycle_and_security`, `step4d_e5_remediation`, and `ui_ux_remediation`.
- A previously reported `E5F-2` assertion in `step4d_e5b_deletion_recovery.test.js` is timing-sensitive around its 120 ms `deferMs` assertion.
- Existing frontend lint debt was reported as 45 problems (32 errors, 13 warnings) across untouched files. Targeted ESLint checks for selected Phase 1/2 modules were reported as passing.
- Checkout retry handling does not provide server-side `Idempotency-Key` deduplication for `409`, `429`, `500`, or `503` retries. A malformed successful proxy response without an order `_id` is also not explicitly guarded before confirmation routing.
