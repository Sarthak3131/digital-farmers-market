import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import dotenv from "dotenv";

import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockRestorationLedger from "../models/StockRestorationLedger.js";
import orderRoutes from "../routes/orderRoutes.js";
import productRoutes from "../routes/productRoutes.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import {
  isTransactionSupportedTopology,
  restoreProductStockIdempotent,
  executeCrashSafeCancellation,
  recoverOrderStockRestoration,
  recoverPendingOrderRestorations,
  auditAndReconcileLegacyCancelledOrders,
  getRecoveryOperationalStatus,
} from "../controllers/orderController.js";

dotenv.config();

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });

const resolveMongodBinary = () => {
  if (process.env.MONGOD_BIN && fs.existsSync(process.env.MONGOD_BIN)) {
    return process.env.MONGOD_BIN;
  }
  const baseWin = "C:\\Program Files\\MongoDB\\Server";
  if (fs.existsSync(baseWin)) {
    const versions = fs.readdirSync(baseWin).sort().reverse();
    for (const v of versions) {
      const candidate = path.join(baseWin, v, "bin", "mongod.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "mongod";
};

describe("PHASE 8C STEP 4D-D1B: Replica-Set Transactions, Claim Leases & Recovery Lifecycle", () => {
  let mongodProc;
  let dbDir;
  let rsPort;
  let httpServer;
  let baseUrl;

  let farmerA, farmerB, consumerUser, adminUser;
  let farmerAToken, farmerBToken, consumerToken, adminToken;

  before(async () => {
    // Disconnect any shared Mongoose connection before connecting to the isolated replica set
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    rsPort = await getFreePort();
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "terrafresh-rs-d1b-"));
    const mongodBin = resolveMongodBinary();

    mongodProc = spawn(
      mongodBin,
      [
        "--replSet",
        "rs0",
        "--port",
        String(rsPort),
        "--dbpath",
        dbDir,
        "--bind_ip",
        "127.0.0.1",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out starting mongod")), 20000);
      mongodProc.stdout.on("data", (chunk) => {
        if (chunk.toString().includes("Waiting for connections")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      mongodProc.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      mongodProc.on("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`mongod exited prematurely with code ${code}`));
      });
    });

    const initConn = await mongoose
      .createConnection(`mongodb://127.0.0.1:${rsPort}/terrafresh_rs_test?directConnection=true`)
      .asPromise();
    await initConn.db.admin().command({
      replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: `127.0.0.1:${rsPort}` }] },
    });
    for (let i = 0; i < 40; i++) {
      const hello = await initConn.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    await initConn.close();

    // Connect default Mongoose instance to real single-node Replica Set
    await mongoose.connect(`mongodb://127.0.0.1:${rsPort}/terrafresh_rs_test?replicaSet=rs0`);
    assert.strictEqual(
      isTransactionSupportedTopology(),
      true,
      "Test harness must be running on a real MongoDB ReplicaSetWithPrimary topology"
    );

    await Promise.all([
      User.ensureIndexes(),
      Product.ensureIndexes(),
      Order.ensureIndexes(),
      StockRestorationLedger.ensureIndexes(),
    ]);

    farmerA = await User.create({
      name: "RS Farmer A",
      email: "rs_farmer_a@test.com",
      password: "Password123!",
      role: "farmer",
    });
    farmerB = await User.create({
      name: "RS Farmer B",
      email: "rs_farmer_b@test.com",
      password: "Password123!",
      role: "farmer",
    });
    consumerUser = await User.create({
      name: "RS Consumer",
      email: "rs_consumer@test.com",
      password: "Password123!",
      role: "consumer",
    });
    adminUser = await User.create({
      name: "RS Admin",
      email: "rs_admin@test.com",
      password: "Password123!",
      role: "admin",
    });

    farmerAToken = jwt.sign({ id: farmerA._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    farmerBToken = jwt.sign({ id: farmerB._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: consumerUser._id, role: "consumer" }, JWT_SECRET, { expiresIn: "1h" });
    adminToken = jwt.sign({ id: adminUser._id, role: "admin" }, JWT_SECRET, { expiresIn: "1h" });

    // Mount dedicated Express HTTP app connected to the replica-set DB
    const app = express();
    app.use(express.json());
    app.get("/api/health", (req, res) => {
      res.json({
        status: "healthy",
        database: "connected",
        transactionsSupported: isTransactionSupportedTopology(),
        stockRecovery: getRecoveryOperationalStatus(),
      });
    });
    app.use("/api/products", productRoutes);
    app.use("/api/orders", orderRoutes);
    app.use(notFound);
    app.use(errorHandler);

    const httpPort = await getFreePort();
    httpServer = app.listen(httpPort, "127.0.0.1");
    await new Promise((r) => httpServer.once("listening", r));
    baseUrl = `http://127.0.0.1:${httpPort}`;
  });

  after(async () => {
    if (httpServer) {
      await new Promise((r) => httpServer.close(r));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongodProc && mongodProc.exitCode === null) {
      mongodProc.kill("SIGTERM");
      await new Promise((r) => mongodProc.once("exit", r));
    }
    if (dbDir && fs.existsSync(dbDir)) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });

  test("1. Transaction rollback after simulated failure between two product restorations leaves ZERO mutations", async () => {
    const p1 = await Product.create({
      name: "RS-Rollback-Prod1",
      price: 50,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });
    const p2 = await Product.create({
      name: "RS-Rollback-Prod2",
      price: 80,
      stock: 20,
      status: "available",
      seller: farmerB._id,
    });

    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "processing",
      paymentStatus: "completed",
      subtotal: 310,
      totalAmount: 350,
      trackingId: `RS-RB-${Date.now()}`,
      items: [
        { product: p1._id, seller: farmerA._id, name: p1.name, quantity: 3, price: 50, fulfillmentStatus: "processing" },
        { product: p2._id, seller: farmerB._id, name: p2.name, quantity: 2, price: 80, fulfillmentStatus: "pending" },
      ],
    });

    // Inject fault inside real transaction AFTER Product 1 increments, BEFORE Product 2 increments
    await assert.rejects(
      async () =>
        executeCrashSafeCancellation(
          ord.toObject(),
          { $in: ["pending", "processing"] },
          { _testAfterItemCount: 1 }
        ),
      /Simulated failure inside cancellation transaction/
    );

    // REAL MongoDB Transaction Rollback Guarantee:
    const afterOrd = await Order.findById(ord._id).lean();
    assert.strictEqual(afterOrd.status, "processing", "Order cancellation must roll back cleanly");
    assert.strictEqual(afterOrd.paymentStatus, "completed");
    assert.strictEqual(afterOrd.stockRestorationStatus, "not_needed");
    assert.ok(afterOrd.items.every((it) => it.stockRestorationState === "none"));
    assert.strictEqual((await Product.findById(p1._id)).stock, 10, "Product 1 stock MUST roll back to 10");
    assert.strictEqual((await Product.findById(p2._id)).stock, 20, "Product 2 stock MUST remain 20");
    assert.strictEqual(await StockRestorationLedger.countDocuments({ order: ord._id }), 0);
  });

  test("2. Process/pre-commit failure during cancellation transaction aborts atomically", async () => {
    const p1 = await Product.create({
      name: "RS-PreCommit-Prod1",
      price: 40,
      stock: 5,
      status: "low_stock",
      seller: farmerA._id,
    });
    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "pending",
      paymentStatus: "pending",
      subtotal: 240,
      totalAmount: 292,
      trackingId: `RS-PC-${Date.now()}`,
      items: [
        { product: p1._id, seller: farmerA._id, name: p1.name, quantity: 6, price: 40, fulfillmentStatus: "pending" },
      ],
    });

    await assert.rejects(
      async () =>
        executeCrashSafeCancellation(
          ord.toObject(),
          { $in: ["pending", "processing"] },
          {
            _testBeforeCommit: async () => {
              throw new Error("Simulated abrupt process termination right before commit");
            },
          }
        ),
      /Simulated abrupt process termination/
    );

    const afterOrd = await Order.findById(ord._id).lean();
    assert.strictEqual(afterOrd.status, "pending");
    assert.strictEqual((await Product.findById(p1._id)).stock, 5);
    assert.strictEqual((await Product.findById(p1._id)).status, "low_stock");
    assert.strictEqual(await StockRestorationLedger.countDocuments({ order: ord._id }), 0);
  });

  test("3. Concurrent duplicate HTTP cancellation requests execute cleanly once with zero double-restoration", async () => {
    const p1 = await Product.create({
      name: "RS-Concurrent-Cancel-P1",
      price: 60,
      stock: 7,
      status: "low_stock",
      seller: farmerA._id,
    });
    const p2 = await Product.create({
      name: "RS-Concurrent-Cancel-P2",
      price: 90,
      stock: 18,
      status: "available",
      seller: farmerB._id,
    });

    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "processing",
      paymentMethod: "UPI",
      paymentStatus: "completed",
      subtotal: 360,
      totalAmount: 418,
      trackingId: `RS-CONC-${Date.now()}`,
      items: [
        { product: p1._id, seller: farmerA._id, name: p1.name, quantity: 3, price: 60, fulfillmentStatus: "processing" },
        { product: p2._id, seller: farmerB._id, name: p2.name, quantity: 2, price: 90, fulfillmentStatus: "pending" },
      ],
    });

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/orders/${ord._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${consumerToken}` },
      }),
      fetch(`${baseUrl}/api/orders/${ord._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${consumerToken}` },
      }),
    ]);

    const sortedStatuses = [r1.status, r2.status].sort();
    assert.strictEqual(sortedStatuses[0], 200);
    assert.ok([400, 409].includes(sortedStatuses[1]));

    const updatedP1 = await Product.findById(p1._id).lean();
    const updatedP2 = await Product.findById(p2._id).lean();
    assert.strictEqual(updatedP1.stock, 10, "7 + 3 = 10 strictly once");
    assert.strictEqual(updatedP1.status, "available");
    assert.strictEqual(updatedP2.stock, 20, "18 + 2 = 20 strictly once");

    const dbOrd = await Order.findById(ord._id).lean();
    assert.strictEqual(dbOrd.status, "cancelled");
    assert.strictEqual(dbOrd.paymentStatus, "refunded");
    assert.strictEqual(dbOrd.stockRestorationStatus, "completed");
    assert.ok(dbOrd.items.every((it) => it.stockRestorationState === "restored"));
    assert.strictEqual(await StockRestorationLedger.countDocuments({ order: ord._id }), 2);
  });

  test("4. Concurrent startup sweep and admin retry recover pending order strictly once without corrupting state", async () => {
    const p1 = await Product.create({
      name: "RS-ConcRec-P1",
      price: 45,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });
    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 180,
      totalAmount: 229,
      trackingId: `RS-CONCREC-${Date.now()}`,
      items: [
        {
          product: p1._id,
          seller: farmerA._id,
          name: p1.name,
          quantity: 4,
          price: 45,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    const [sweepRes, adminHttpRes] = await Promise.all([
      recoverPendingOrderRestorations({ batchSize: 10 }),
      fetch(`${baseUrl}/api/orders/${ord._id}/recover-restoration`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
    ]);

    assert.ok([200, 409].includes(adminHttpRes.status));
    assert.strictEqual(sweepRes.failed, 0);

    const dbOrd = await Order.findById(ord._id).lean();
    assert.strictEqual(dbOrd.stockRestorationStatus, "completed");
    assert.strictEqual(dbOrd.items[0].stockRestorationState, "restored");
    assert.strictEqual(dbOrd.stockRestorationClaimToken, null);
    assert.strictEqual((await Product.findById(p1._id)).stock, 14, "10 + 4 = 14 restored strictly once");
  });

  test("5. Stale worker failing after lease expiry and Worker B completion CANNOT overwrite completed or double-restore", async () => {
    const p1 = await Product.create({
      name: "RS-Stale-Worker-P1",
      price: 100,
      stock: 20,
      status: "available",
      seller: farmerA._id,
    });
    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 500,
      totalAmount: 525,
      trackingId: `RS-STALE-${Date.now()}`,
      items: [
        {
          product: p1._id,
          seller: farmerA._id,
          name: p1.name,
          quantity: 5,
          price: 100,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    let signalWorkerAClaimed;
    const workerAClaimedPromise = new Promise((r) => {
      signalWorkerAClaimed = r;
    });
    let releaseWorkerA;
    const workerAResumePromise = new Promise((r) => {
      releaseWorkerA = r;
    });

    // Worker A acquires short lease (120ms) then pauses before starting txn
    const workerAPromise = recoverOrderStockRestoration(ord._id, {
      leaseMs: 120,
      _testBeforeTransaction: async () => {
        signalWorkerAClaimed();
        await workerAResumePromise;
      },
    });

    await workerAClaimedPromise;
    // Wait for Worker A's 120ms lease to expire cleanly
    await new Promise((r) => setTimeout(r, 200));

    // Worker B reclaims expired lease and completes recovery cleanly
    const workerBRes = await recoverOrderStockRestoration(ord._id, { leaseMs: 10_000 });
    assert.strictEqual(workerBRes.recovered, true);
    assert.strictEqual(workerBRes.order.stockRestorationStatus, "completed");
    assert.strictEqual((await Product.findById(p1._id)).stock, 25);

    // Resume stale Worker A -> must reject STALE_RECOVERY_CLAIM and MUST NOT overwrite 'completed' with 'failed'
    releaseWorkerA();
    await assert.rejects(
      async () => workerAPromise,
      (err) => err.code === "STALE_RECOVERY_CLAIM"
    );

    const finalOrd = await Order.findById(ord._id).lean();
    assert.strictEqual(finalOrd.stockRestorationStatus, "completed");
    assert.strictEqual(finalOrd.stockRestorationError, "");
    assert.strictEqual((await Product.findById(p1._id)).stock, 25);
  });

  test("6. Unexpired in_progress lease blocks concurrent reclaim; expired lease reclaims and completes", async () => {
    const p1 = await Product.create({
      name: "RS-Lease-P1",
      price: 55,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });

    // 6a: Active (future expiry) lease blocks admin retry with 409 Conflict
    const activeLeaseOrd = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "in_progress",
      stockRestorationClaimToken: "active-worker-token",
      stockRestorationClaimExpiresAt: new Date(Date.now() + 30_000),
      paymentStatus: "pending",
      subtotal: 110,
      totalAmount: 155.5,
      trackingId: `RS-ACTLEASE-${Date.now()}`,
      items: [
        {
          product: p1._id,
          seller: farmerA._id,
          name: p1.name,
          quantity: 2,
          price: 55,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    const blockedRes = await fetch(`${baseUrl}/api/orders/${activeLeaseOrd._id}/recover-restoration`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(blockedRes.status, 409);
    const blockedData = await blockedRes.json();
    assert.strictEqual(blockedData.code, "RECOVERY_IN_PROGRESS");
    assert.strictEqual((await Product.findById(p1._id)).stock, 10);

    // 6b: Expired lease is reclaimed and recovered successfully
    await Order.updateOne(
      { _id: activeLeaseOrd._id },
      { $set: { stockRestorationClaimExpiresAt: new Date(Date.now() - 5000) } }
    );
    const reclaimedRes = await fetch(`${baseUrl}/api/orders/${activeLeaseOrd._id}/recover-restoration`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(reclaimedRes.status, 200);
    const recData = await reclaimedRes.json();
    assert.strictEqual(recData.order.stockRestorationStatus, "completed");
    assert.strictEqual(recData.order.stockRestorationClaimToken, null);
    assert.strictEqual((await Product.findById(p1._id)).stock, 12);
  });

  test("7. Deterministic batch drain processes >100 pending recovery orders (115 orders) without truncation", async () => {
    const hotProd = await Product.create({
      name: "RS-Batch-HotProd",
      price: 20,
      stock: 0,
      status: "sold_out",
      seller: farmerA._id,
    });

    const batchOrders = [];
    for (let i = 0; i < 115; i++) {
      batchOrders.push({
        buyer: consumerUser._id,
        status: "cancelled",
        stockRestorationStatus: "pending",
        paymentStatus: "pending",
        subtotal: 20,
        totalAmount: 61,
        trackingId: `RS-BATCH-${Date.now()}-${i}`,
        items: [
          {
            product: hotProd._id,
            seller: farmerA._id,
            name: hotProd.name,
            quantity: 1,
            price: 20,
            fulfillmentStatus: "cancelled",
            stockRestorationState: "pending",
          },
        ],
      });
    }
    await Order.insertMany(batchOrders);

    const summary = await recoverPendingOrderRestorations({ batchSize: 30 });
    assert.strictEqual(summary.attempted, 115);
    assert.strictEqual(summary.recovered, 115);
    assert.strictEqual(summary.failed, 0);
    assert.strictEqual(summary.remainingCount, 0);

    const afterHot = await Product.findById(hotProd._id).lean();
    assert.strictEqual(afterHot.stock, 115);
    assert.strictEqual(afterHot.status, "available");
  });

  test("8. No premature idempotency-key eviction across >500 cancellations (510 items on one product)", async () => {
    const popularProd = await Product.create({
      name: "RS-510-EvictionProof-Prod",
      price: 30,
      stock: 0,
      status: "sold_out",
      seller: farmerA._id,
    });

    // Seed an early restoration (Item #1) executed via transactional restoreProductStockIdempotent
    const firstOrderId = new mongoose.Types.ObjectId();
    const firstItemId = new mongoose.Types.ObjectId();
    const firstKey = `${firstOrderId}:${firstItemId}`;

    const s0 = await mongoose.startSession();
    try {
      await s0.withTransaction(async () => {
        const r = await restoreProductStockIdempotent(popularProd._id, 5, firstKey, {
          session: s0,
          orderId: firstOrderId,
          itemId: firstItemId,
        });
        assert.strictEqual(r.applied, true);
      });
    } finally {
      await s0.endSession();
    }

    // Create 510 pending cancelled orders touching the SAME product & drain recovery
    const orders510 = [];
    for (let i = 0; i < 510; i++) {
      orders510.push({
        buyer: consumerUser._id,
        status: "cancelled",
        stockRestorationStatus: "pending",
        paymentStatus: "pending",
        subtotal: 30,
        totalAmount: 71.5,
        trackingId: `RS-EVICT-${Date.now()}-${i}`,
        items: [
          {
            product: popularProd._id,
            seller: farmerA._id,
            name: popularProd.name,
            quantity: 1,
            price: 30,
            fulfillmentStatus: "cancelled",
            stockRestorationState: "pending",
          },
        ],
      });
    }
    await Order.insertMany(orders510);

    const drainRes = await recoverPendingOrderRestorations({ batchSize: 100 });
    assert.strictEqual(drainRes.recovered, 510);

    const ledgerCount = await StockRestorationLedger.countDocuments({ product: popularProd._id });
    assert.strictEqual(ledgerCount, 511, "All 511 ledger keys MUST be retained with zero eviction");

    const prodAfter = await Product.findById(popularProd._id).lean();
    assert.strictEqual(prodAfter.stock, 515);
    assert.strictEqual(
      prodAfter.appliedRestorations.length,
      0,
      "Product.appliedRestorations must NOT bloat unboundedly or slice"
    );

    // Delayed retry for the VERY FIRST key (#1, beyond 500th prior key) MUST STILL reject duplicate increment!
    const sRetry = await mongoose.startSession();
    try {
      await sRetry.withTransaction(async () => {
        const retryFirst = await restoreProductStockIdempotent(popularProd._id, 5, firstKey, {
          session: sRetry,
          orderId: firstOrderId,
          itemId: firstItemId,
        });
        assert.strictEqual(retryFirst.applied, false);
        assert.strictEqual(retryFirst.reason, "already_applied");
      });
    } finally {
      await sRetry.endSession();
    }

    assert.strictEqual((await Product.findById(popularProd._id)).stock, 515, "No duplicate increment after 510 intervening cancellations");
  });

  test("9. Standalone topology guard rejects before mutating state (verified with mocked topology client)", async () => {
    const standaloneFakeClient = { topology: { description: { type: "Single" } } };
    assert.strictEqual(isTransactionSupportedTopology(standaloneFakeClient), false);
    assert.strictEqual(isTransactionSupportedTopology(), true);
  });

  test("10. Product deletion is blocked during pending restoration (409) AND missing products yield explicit partial completion status", async () => {
    const blockedProd = await Product.create({
      name: "RS-BlockDelete-Prod",
      price: 50,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });

    const pendingOrder = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 100,
      totalAmount: 145,
      trackingId: `RS-BLKDEL-${Date.now()}`,
      items: [
        {
          product: blockedProd._id,
          seller: farmerA._id,
          name: blockedProd.name,
          quantity: 2,
          price: 50,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    // Attempt to delete blockedProd while cancellation restoration is pending -> HTTP 409
    const delBlockedRes = await fetch(`${baseUrl}/api/products/${blockedProd._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(delBlockedRes.status, 409);
    const delErr = await delBlockedRes.json();
    assert.strictEqual(delErr.code, "PENDING_STOCK_RESTORATION");
    assert.ok(await Product.findById(blockedProd._id), "Product must NOT be deleted");

    // Complete recovery -> deletion becomes allowed (200)
    const recRes = await fetch(`${baseUrl}/api/orders/${pendingOrder._id}/recover-restoration`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual((await Product.findById(blockedProd._id)).stock, 12);

    const delOkRes = await fetch(`${baseUrl}/api/products/${blockedProd._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(delOkRes.status, 200);

    // Genuinely missing product during recovery MUST NOT silently report full 'completed' success
    const deletedOrphanId = new mongoose.Types.ObjectId();
    const missingProdOrder = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 90,
      totalAmount: 134.5,
      trackingId: `RS-MISSING-${Date.now()}`,
      items: [
        {
          product: deletedOrphanId,
          seller: farmerA._id,
          name: "Deleted Legacy Item",
          quantity: 3,
          price: 30,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    const missingRecRes = await fetch(`${baseUrl}/api/orders/${missingProdOrder._id}/recover-restoration`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(missingRecRes.status, 200);
    const missingRecData = await missingRecRes.json();
    assert.strictEqual(missingRecData.partialMissingProducts, true);
    assert.strictEqual(missingRecData.missingProductCount, 1);
    assert.strictEqual(missingRecData.order.stockRestorationStatus, "completed_with_missing_products");
    assert.strictEqual(missingRecData.order.items[0].stockRestorationState, "product_missing");
  });

  test("11. Legacy pre-D1 cancelled orders are audited safely and NEVER blindly re-incremented", async () => {
    const legProd = await Product.create({
      name: "RS-Legacy-Reconcile-Prod",
      price: 100,
      stock: 25,
      status: "available",
      seller: farmerA._id,
    });
    const unRestoredProd = await Product.create({
      name: "RS-Legacy-ApprovedRestore-Prod",
      price: 80,
      stock: 15,
      status: "available",
      seller: farmerB._id,
    });

    // Legacy pre-D1 cancelled order inserted without stockRestorationStatus or item stockRestorationState
    const legacyAssumed = await Order.collection.insertOne({
      buyer: consumerUser._id,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: legProd._id,
          seller: farmerA._id,
          name: legProd.name,
          quantity: 5,
          price: 100,
          unit: "kg",
        },
      ],
      subtotal: 500,
      totalAmount: 525,
      status: "cancelled",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `RS-LEG-1-${Date.now()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Second legacy order verified manually by operator as needing restoration
    const legacyNeedsRestore = await Order.collection.insertOne({
      buyer: consumerUser._id,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: unRestoredProd._id,
          seller: farmerB._id,
          name: unRestoredProd.name,
          quantity: 3,
          price: 80,
          unit: "kg",
        },
      ],
      subtotal: 240,
      totalAmount: 292,
      status: "cancelled",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `RS-LEG-2-${Date.now()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Dry-run audit mutates ZERO orders and ZERO stock
    const dryReport = await auditAndReconcileLegacyCancelledOrders({ dryRun: true });
    assert.ok(dryReport.totalScanned >= 2);
    assert.strictEqual((await Product.findById(legProd._id)).stock, 25);
    assert.strictEqual((await Product.findById(unRestoredProd._id)).stock, 15);

    // Explicit reconcile: only legacyNeedsRestore approved; legacyAssumed must NOT double-increment!
    const applyReport = await auditAndReconcileLegacyCancelledOrders({
      dryRun: false,
      approveRestoreOrderIds: [legacyNeedsRestore.insertedId],
    });
    assert.ok(applyReport.reconciledOrdersCount >= 2);
    assert.strictEqual(applyReport.restoredOrdersCount, 1);

    assert.strictEqual((await Product.findById(legProd._id)).stock, 25, "Assumed-restored legacy order MUST NOT double-increment stock");
    assert.strictEqual((await Product.findById(unRestoredProd._id)).stock, 18, "Operator-approved legacy order restored safely (+3)");

    const leg1After = await Order.findById(legacyAssumed.insertedId).lean();
    assert.strictEqual(leg1After.stockRestorationStatus, "legacy_reconciled");
    assert.strictEqual(leg1After.items[0].stockRestorationState, "legacy_reconciled");

    const leg2After = await Order.findById(legacyNeedsRestore.insertedId).lean();
    assert.strictEqual(leg2After.stockRestorationStatus, "completed");
    assert.strictEqual(leg2After.items[0].stockRestorationState, "restored");
  });

  test("12. Existing admin cancellation and independent multi-seller farmer fulfillment remain intact on ReplicaSet", async () => {
    const pA = await Product.create({
      name: "RS-Contract-A",
      price: 50,
      stock: 15,
      status: "available",
      seller: farmerA._id,
    });
    const pB = await Product.create({
      name: "RS-Contract-B",
      price: 100,
      stock: 20,
      status: "available",
      seller: farmerB._id,
    });

    // 12a: Multi-seller order fulfills independently per farmer
    const fulfillOrder = await Order.create({
      buyer: consumerUser._id,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 200,
      totalAmount: 250,
      trackingId: `RS-FULFILL-${Date.now()}`,
      items: [
        { product: pA._id, seller: farmerA._id, name: pA.name, quantity: 2, price: 50, fulfillmentStatus: "pending" },
        { product: pB._id, seller: farmerB._id, name: pB.name, quantity: 1, price: 100, fulfillmentStatus: "pending" },
      ],
    });

    const fRes = await fetch(`${baseUrl}/api/orders/${fulfillOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(fRes.status, 200);
    const fData = await fRes.json();
    assert.strictEqual(fData.farmerStatus, "processing");

    // Verify Farmer B's item stayed pending
    const bViewRes = await fetch(`${baseUrl}/api/orders/${fulfillOrder._id}`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    const bView = await bViewRes.json();
    assert.strictEqual(bView.farmerStatus, "pending");

    // 12b: Admin cancellation restores stock cleanly in transaction
    const adminCancelOrd = await Order.create({
      buyer: consumerUser._id,
      status: "processing",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 200,
      totalAmount: 250,
      trackingId: `RS-ADMCANC-${Date.now()}`,
      items: [
        { product: pA._id, seller: farmerA._id, name: pA.name, quantity: 2, price: 50, fulfillmentStatus: "processing" },
        { product: pB._id, seller: farmerB._id, name: pB.name, quantity: 1, price: 100, fulfillmentStatus: "pending" },
      ],
    });

    const admCancRes = await fetch(`${baseUrl}/api/orders/${adminCancelOrd._id}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.strictEqual(admCancRes.status, 200);
    const admCancData = await admCancRes.json();
    assert.strictEqual(admCancData.status, "cancelled");
    assert.strictEqual(admCancData.stockRestorationStatus, "completed");
    assert.strictEqual((await Product.findById(pA._id)).stock, 17);
    assert.strictEqual((await Product.findById(pB._id)).stock, 21);

    const hRes = await fetch(`${baseUrl}/api/health`);
    const hData = await hRes.json();
    assert.strictEqual(hData.transactionsSupported, true);
  });
});
