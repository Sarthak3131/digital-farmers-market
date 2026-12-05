import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import dotenv from "dotenv";

import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockRestorationLedger from "../models/StockRestorationLedger.js";
import express from "express";
import {
  recoverPendingOrderRestorations,
  runBoundedStartupRecovery,
  getRecoveryOperationalStatus,
  isRecoverySweepActive,
  auditAndReconcileLegacyCancelledOrders,
  executeTransactionalCheckout,
  beginRecoveryShutdown,
  resetRecoveryShutdownState,
  waitForActiveRecoverySweep,
  isTransactionSupportedTopology,
} from "../controllers/orderController.js";
import { createGracefulShutdownHandler } from "../utils/gracefulShutdown.js";
import {
  startIsolatedReplicaSetApp,
  startIsolatedStandaloneApp,
} from "./helpers/rsTestServer.js";

dotenv.config();

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

describe("PHASE 8C STEP 4D-D1C: Startup Recovery, Legacy Precision & Transactional Checkout", () => {
  let rsHarness;
  let baseUrl;
  let farmerA, farmerB, consumerUser;
  let consumerToken;

  before(async () => {
    rsHarness = await startIsolatedReplicaSetApp({
      dbName: "terrafresh_d1c_test",
      prefix: "terrafresh-rs-d1c-",
    });
    baseUrl = rsHarness.baseUrl;

    farmerA = await User.create({
      name: "D1C Farmer A",
      email: "d1c_farmer_a@test.com",
      password: "Password123!",
      role: "farmer",
    });
    farmerB = await User.create({
      name: "D1C Farmer B",
      email: "d1c_farmer_b@test.com",
      password: "Password123!",
      role: "farmer",
    });
    consumerUser = await User.create({
      name: "D1C Consumer",
      email: "d1c_consumer@test.com",
      password: "Password123!",
      role: "consumer",
    });

    consumerToken = jwt.sign(
      { id: consumerUser._id, role: "consumer" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
  });

  after(async () => {
    if (rsHarness) await rsHarness.stop();
  });

  // ==========================================================================
  // FIX A: Startup recovery timeout observability & single-flight periodic sweep
  // ==========================================================================

  test("A1. Startup recovery completes within budget and /api/health reports healthy", async () => {
    const prod = await Product.create({
      name: "D1C-Startup-WithinBudget",
      price: 50,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });
    await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 100,
      totalAmount: 145,
      trackingId: `D1C-BOOT-OK-${Date.now()}`,
      items: [
        {
          product: prod._id,
          seller: farmerA._id,
          name: prod.name,
          quantity: 4,
          price: 50,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    const res = await runBoundedStartupRecovery({ timeoutMs: 5000 });
    assert.strictEqual(res.timedOut, false);
    assert.strictEqual(res.recovered, 1);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = await healthRes.json();
    assert.strictEqual(health.transactionsSupported, true);
    assert.strictEqual(health.stockRecovery.state, "healthy");
    assert.strictEqual(health.stockRecovery.timedOut, false);
    assert.strictEqual(health.stockRecovery.pendingCount, 0);
    assert.strictEqual((await Product.findById(prod._id)).stock, 14);
  });

  test("A2-A5. Startup timeout sets timed_out on /api/health, blocks overlapping periodic work, and later completion updates health cleanly", async () => {
    const prod = await Product.create({
      name: "D1C-Startup-Timeout-Prod",
      price: 40,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });

    const ord1 = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 80,
      totalAmount: 124,
      trackingId: `D1C-TO-1-${Date.now()}`,
      items: [
        {
          product: prod._id,
          seller: farmerA._id,
          name: prod.name,
          quantity: 2,
          price: 40,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });
    const ord2 = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 80,
      totalAmount: 124,
      trackingId: `D1C-TO-2-${Date.now()}`,
      items: [
        {
          product: prod._id,
          seller: farmerA._id,
          name: prod.name,
          quantity: 3,
          price: 40,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    let signalFirstEntered;
    const firstEntered = new Promise((r) => {
      signalFirstEntered = r;
    });
    let releaseSlowHook;
    const slowHookPromise = new Promise((r) => {
      releaseSlowHook = r;
    });

    // Trigger startup recovery with tight 100ms budget while order hook stalls
    const startupResult = await runBoundedStartupRecovery({
      timeoutMs: 100,
      _testBeforeOrderRecovery: async () => {
        signalFirstEntered();
        await slowHookPromise;
      },
    });

    await firstEntered;
    assert.strictEqual(startupResult.timedOut, true);

    // Health endpoint MUST report timed_out explicitly (NOT stuck at 'recovering'!)
    const hRes1 = await fetch(`${baseUrl}/api/health`);
    const h1 = await hRes1.json();
    assert.strictEqual(h1.stockRecovery.state, "timed_out");
    assert.strictEqual(h1.stockRecovery.timedOut, true);
    assert.match(h1.stockRecovery.lastError, /budget|timed out/i);

    // Periodic recovery sweep fired while slow underlying sweep is active MUST NOT run concurrently
    assert.strictEqual(isRecoverySweepActive(), true);
    const overlappingPeriodic = await recoverPendingOrderRestorations({
      skipIfRunning: true,
      respectBackoff: true,
    });
    assert.strictEqual(overlappingPeriodic.skipped, true);
    assert.strictEqual(overlappingPeriodic.reason, "sweep_already_in_progress");

    // Release slow hook: AbortSignal stops loop before recovering ord1/ord2; status stays timed_out
    releaseSlowHook();
    const bgSummary = await startupResult.backgroundPromise;
    assert.strictEqual(bgSummary.timedOut, true);
    assert.strictEqual(isRecoverySweepActive(), false);

    // Now test case 3: Underlying task finishes the LAST remaining order right after budget timeout
    // Simulate a task that completes its in-flight order cleanly -> state recovers to healthy!
    const recoveryAfterDrain = await recoverPendingOrderRestorations({ batchSize: 50 });
    assert.strictEqual(recoveryAfterDrain.recovered, 2);
    assert.strictEqual(recoveryAfterDrain.remainingCount, 0);

    const hResHealthy = await fetch(`${baseUrl}/api/health`);
    const hHealthy = await hResHealthy.json();
    assert.strictEqual(hHealthy.stockRecovery.state, "healthy");
    assert.strictEqual(hHealthy.stockRecovery.timedOut, false);
    assert.strictEqual(hHealthy.stockRecovery.pendingCount, 0);
    assert.strictEqual((await Product.findById(prod._id)).stock, 15);

    // Cleanup status assertions on ord1/ord2
    assert.strictEqual((await Order.findById(ord1._id)).stockRestorationStatus, "completed");
    assert.strictEqual((await Order.findById(ord2._id)).stockRestorationStatus, "completed");

    // Verify case 3: Underlying task finishes the LAST remaining order right AFTER timeout fired -> health updates from timed_out to healthy cleanly
    const ordLate = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 40,
      totalAmount: 82,
      trackingId: `D1C-LATE-${Date.now()}`,
      items: [
        {
          product: prod._id,
          seller: farmerA._id,
          name: prod.name,
          quantity: 1,
          price: 40,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });
    const lateStart = await runBoundedStartupRecovery({
      timeoutMs: 80,
      _testAfterOrderRecovery: async () => {
        // Delay settling slightly AFTER ordLate itself was already recovered so timeoutPromise wins race first
        await new Promise((r) => setTimeout(r, 150));
      },
    });
    assert.strictEqual(lateStart.timedOut, true);
    assert.strictEqual(getRecoveryOperationalStatus().state, "timed_out");
    const lateBgSummary = await lateStart.backgroundPromise;
    assert.strictEqual(lateBgSummary.recovered, 1);
    assert.strictEqual(lateBgSummary.remainingCount, 0);
    assert.strictEqual(getRecoveryOperationalStatus().state, "healthy");
    assert.strictEqual(getRecoveryOperationalStatus().timedOut, false);
    assert.strictEqual((await Order.findById(ordLate._id)).stockRestorationStatus, "completed");
    assert.strictEqual((await Product.findById(prod._id)).stock, 16);
  });

  // ==========================================================================
  // FIX B: Legacy reconciliation per-item precision
  // ==========================================================================

  test("B1-B5. Mixed legacy items preserve restored markers, respect dry-run, honor --restore-ids, and remain idempotent", async () => {
    const pTracked = await Product.create({
      name: "D1C-Leg-Tracked",
      price: 50,
      stock: 30,
      status: "available",
      seller: farmerA._id,
    });
    const pAssumed = await Product.create({
      name: "D1C-Leg-Assumed",
      price: 60,
      stock: 40,
      status: "available",
      seller: farmerB._id,
    });
    const pApproved = await Product.create({
      name: "D1C-Leg-Approved",
      price: 70,
      stock: 20,
      status: "available",
      seller: farmerA._id,
    });

    const mixedOrdId = new mongoose.Types.ObjectId();
    const mixedItem1Id = new mongoose.Types.ObjectId();
    const mixedItem2Id = new mongoose.Types.ObjectId();

    // Pre-create durable ledger entry ONLY for Item 1 on mixed order
    await StockRestorationLedger.create({
      restorationKey: `${mixedOrdId}:${mixedItem1Id}`,
      order: mixedOrdId,
      itemId: mixedItem1Id,
      product: pTracked._id,
      quantity: 2,
      status: "applied",
    });

    await Order.collection.insertOne({
      _id: mixedOrdId,
      buyer: consumerUser._id,
      status: "cancelled",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 220,
      totalAmount: 271,
      trackingId: `D1C-MIXED-${Date.now()}`,
      items: [
        { _id: mixedItem1Id, product: pTracked._id, seller: farmerA._id, name: pTracked.name, quantity: 2, price: 50 },
        { _id: mixedItem2Id, product: pAssumed._id, seller: farmerB._id, name: pAssumed.name, quantity: 2, price: 60 },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Order where ALL items already have ledger entries
    const allRestoredOrdId = new mongoose.Types.ObjectId();
    const allRestoredItemId = new mongoose.Types.ObjectId();
    await StockRestorationLedger.create({
      restorationKey: `${allRestoredOrdId}:${allRestoredItemId}`,
      order: allRestoredOrdId,
      itemId: allRestoredItemId,
      product: pTracked._id,
      quantity: 1,
      status: "applied",
    });
    await Order.collection.insertOne({
      _id: allRestoredOrdId,
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "not_needed",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 50,
      totalAmount: 92.5,
      trackingId: `D1C-ALLRES-${Date.now()}`,
      items: [
        { _id: allRestoredItemId, product: pTracked._id, seller: farmerA._id, name: pTracked.name, quantity: 1, price: 50 },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Order explicitly approved for restoration via operator --restore-ids
    const approvedOrdInsert = await Order.collection.insertOne({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "not_needed",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 210,
      totalAmount: 260.5,
      trackingId: `D1C-APPLEG-${Date.now()}`,
      items: [
        { _id: new mongoose.Types.ObjectId(), product: pApproved._id, seller: farmerA._id, name: pApproved.name, quantity: 3, price: 70 },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 1. Dry-run causes ZERO DB mutations
    const dryRes = await auditAndReconcileLegacyCancelledOrders();
    assert.strictEqual(dryRes.dryRun, true);
    assert.strictEqual(dryRes.totalScanned, 3);
    assert.strictEqual((await Product.findById(pTracked._id)).stock, 30);
    assert.strictEqual((await Product.findById(pAssumed._id)).stock, 40);
    assert.strictEqual((await Product.findById(pApproved._id)).stock, 20);
    assert.strictEqual((await Order.findById(mixedOrdId)).stockRestorationStatus, "not_needed");

    // 2. Apply with explicit restore ID only for approvedOrdInsert
    const applyRes = await auditAndReconcileLegacyCancelledOrders({
      dryRun: false,
      approveRestoreOrderIds: [approvedOrdInsert.insertedId],
    });
    assert.strictEqual(applyRes.reconciledOrdersCount, 3);
    assert.strictEqual(applyRes.restoredOrdersCount, 1);

    // Mixed order: Item 1 preserved/marked 'restored', Item 2 marked 'legacy_reconciled' (NOT overwritten to same value!)
    const mixedAfter = await Order.findById(mixedOrdId).lean();
    assert.strictEqual(mixedAfter.stockRestorationStatus, "legacy_reconciled");
    assert.strictEqual(mixedAfter.items[0].stockRestorationState, "restored");
    assert.strictEqual(mixedAfter.items[1].stockRestorationState, "legacy_reconciled");

    // All-restored order: marked 'completed' and item 'restored' without adding stock
    const allResAfter = await Order.findById(allRestoredOrdId).lean();
    assert.strictEqual(allResAfter.stockRestorationStatus, "completed");
    assert.strictEqual(allResAfter.items[0].stockRestorationState, "restored");

    // Approved order: stock incremented strictly once (+3 -> 23)
    const appAfter = await Order.findById(approvedOrdInsert.insertedId).lean();
    assert.strictEqual(appAfter.stockRestorationStatus, "completed");
    assert.strictEqual(appAfter.items[0].stockRestorationState, "restored");

    assert.strictEqual((await Product.findById(pTracked._id)).stock, 30);
    assert.strictEqual((await Product.findById(pAssumed._id)).stock, 40);
    assert.strictEqual((await Product.findById(pApproved._id)).stock, 23);

    // 3. Repeated reconciliation is strictly idempotent (zero work, zero stock changes)
    const repeatRes = await auditAndReconcileLegacyCancelledOrders({ dryRun: false });
    assert.strictEqual(repeatRes.totalScanned, 0);
    assert.strictEqual(repeatRes.reconciledOrdersCount, 0);
    assert.strictEqual((await Product.findById(pApproved._id)).stock, 23);
  });

  // ==========================================================================
  // FIX C: Transactional checkout (createOrder) & standalone enforcement
  // ==========================================================================

  test("C1-C2. Single-product and multi-product checkout succeed atomically on ReplicaSet", async () => {
    const p1 = await Product.create({
      name: "D1C-CO-Single",
      price: 100,
      stock: 12,
      status: "available",
      seller: farmerA._id,
    });
    const p2 = await Product.create({
      name: "D1C-CO-Second",
      price: 200,
      stock: 5,
      status: "low_stock",
      seller: farmerB._id,
    });

    // Single product checkout (subtotal 300 -> tax 15, delivery 40 -> total 355)
    const singleRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({
        items: [{ product: p1._id.toString(), quantity: 3, price: 1 }], // tampered price ignored
        shippingAddress: { address: "1 Farm Way", phone: "9876543210" },
        paymentMethod: "COD",
      }),
    });
    assert.strictEqual(singleRes.status, 201);
    const singleOrd = await singleRes.json();
    assert.strictEqual(singleOrd.subtotal, 300);
    assert.strictEqual(singleOrd.tax, 15);
    assert.strictEqual(singleOrd.deliveryFee, 40);
    assert.strictEqual(singleOrd.totalAmount, 355);
    assert.strictEqual(singleOrd.paymentStatus, "pending");
    const dbP1AfterSingle = await Product.findById(p1._id).lean();
    assert.strictEqual(dbP1AfterSingle.stock, 9);
    assert.strictEqual(dbP1AfterSingle.status, "low_stock");

    // Multi-product checkout reaching free delivery & sold_out on p2
    const multiRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({
        items: [
          { product: p1._id.toString(), quantity: 2 }, // 200
          { product: p2._id.toString(), quantity: 5 }, // 1000 -> total sub 1200 >= 500
        ],
        shippingAddress: { address: "2 Farm Way", phone: "9876543210" },
        paymentMethod: "UPI",
      }),
    });
    assert.strictEqual(multiRes.status, 201);
    const multiOrd = await multiRes.json();
    assert.strictEqual(multiOrd.subtotal, 1200);
    assert.strictEqual(multiOrd.deliveryFee, 0);
    assert.strictEqual(multiOrd.paymentStatus, "pending");
    assert.strictEqual((await Product.findById(p1._id)).stock, 7);
    const dbP2After = await Product.findById(p2._id).lean();
    assert.strictEqual(dbP2After.stock, 0);
    assert.strictEqual(dbP2After.status, "sold_out");
  });

  test("C3-C4-C5. Checkout transaction rolls back on 2nd-product failure, pre-order failure, and handles transient conflict retry cleanly", async () => {
    const p1 = await Product.create({
      name: "D1C-CO-RB1",
      price: 100,
      stock: 15,
      status: "available",
      seller: farmerA._id,
    });
    const p2 = await Product.create({
      name: "D1C-CO-RB2",
      price: 50,
      stock: 10,
      status: "available",
      seller: farmerB._id,
    });

    const ordersCountBefore = await Order.countDocuments();

    // C3: Failure during 2nd product deduction rolls back 1st deduction cleanly
    await assert.rejects(
      async () =>
        executeTransactionalCheckout({
          buyerId: consumerUser._id,
          items: [
            { product: p1._id.toString(), quantity: 4 },
            { product: p2._id.toString(), quantity: 2 },
          ],
          shippingAddress: { address: "3 Farm Way", phone: "9876543210" },
          _testAfterProductIndex: 1,
        }),
      /Simulated failure during multi-product checkout/
    );
    assert.strictEqual((await Product.findById(p1._id)).stock, 15, "Product 1 rolled back completely");
    assert.strictEqual((await Product.findById(p2._id)).stock, 10);
    assert.strictEqual(await Order.countDocuments(), ordersCountBefore);

    // C4: Failure right before Order.create rolls back ALL deductions
    await assert.rejects(
      async () =>
        executeTransactionalCheckout({
          buyerId: consumerUser._id,
          items: [
            { product: p1._id.toString(), quantity: 4 },
            { product: p2._id.toString(), quantity: 3 },
          ],
          shippingAddress: { address: "3 Farm Way", phone: "9876543210" },
          _testBeforeCreateOrder: async () => {
            throw new Error("Simulated crash right before Order persistence");
          },
        }),
      /Simulated crash right before Order persistence/
    );
    assert.strictEqual((await Product.findById(p1._id)).stock, 15);
    assert.strictEqual((await Product.findById(p2._id)).stock, 10);
    assert.strictEqual(await Order.countDocuments(), ordersCountBefore);

    // C5: Simulated TransientTransactionError triggers retry cleanly with ZERO duplicate orders or double deduction
    const retriedOrder = await executeTransactionalCheckout({
      buyerId: consumerUser._id,
      items: [
        { product: p1._id.toString(), quantity: 5 },
        { product: p2._id.toString(), quantity: 2 },
      ],
      shippingAddress: { address: "4 Retry Way", phone: "9876543210" },
      _testSimulateTransientConflictOnce: true,
    });
    assert.ok(retriedOrder._id);
    assert.strictEqual(await Order.countDocuments(), ordersCountBefore + 1, "Exact 1 Order created across retry");
    assert.strictEqual((await Product.findById(p1._id)).stock, 10, "Deducted once (15 - 5)");
    assert.strictEqual((await Product.findById(p2._id)).stock, 8, "Deducted once (10 - 2)");

    // C5b: Concurrent HTTP checkouts on scarce stock never oversell or corrupt state
    const scarceProd = await Product.create({
      name: "D1C-CO-Scarce",
      price: 120,
      stock: 6,
      status: "low_stock",
      seller: farmerA._id,
    });
    const concurrentReqs = [1, 2, 3, 4].map(() =>
      fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
        body: JSON.stringify({
          items: [{ product: scarceProd._id.toString(), quantity: 3 }],
          shippingAddress: { address: "Race St", phone: "9876543210" },
        }),
      })
    );
    const concurrentRes = await Promise.all(concurrentReqs);
    const statuses = concurrentRes.map((r) => r.status);
    assert.strictEqual(statuses.filter((s) => s === 201).length, 2, "Exactly 2 of 4 succeed (6 / 3)");
    assert.strictEqual(statuses.filter((s) => s === 400).length, 2, "Losing contention requests must fail deterministically with HTTP 400");
    const finalScarce = await Product.findById(scarceProd._id).lean();
    assert.strictEqual(finalScarce.stock, 0);
    assert.strictEqual(finalScarce.status, "sold_out");
  });

  test("A6 (D1E). 3+ concurrent recoverPendingOrderRestorations callers (skipIfRunning: false) serialize cleanly without overlapping sweeps", async () => {
    const p = await Product.create({
      name: "D1E-Sweep-Serial-Prod",
      price: 25,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });
    const ord = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentStatus: "pending",
      subtotal: 75,
      totalAmount: 118.75,
      trackingId: `D1E-SER-${Date.now()}`,
      items: [
        {
          product: p._id,
          seller: farmerA._id,
          name: p.name,
          quantity: 3,
          price: 25,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });

    let activeSweeps = 0;
    let maxConcurrentSweeps = 0;
    let totalExecutions = 0;
    let signalFirstStarted;
    const firstStarted = new Promise((r) => {
      signalFirstStarted = r;
    });
    let releaseFirst;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });

    const p1 = recoverPendingOrderRestorations({
      skipIfRunning: false,
      _testOnSweepStart: async () => {
        totalExecutions++;
        activeSweeps++;
        maxConcurrentSweeps = Math.max(maxConcurrentSweeps, activeSweeps);
        signalFirstStarted();
        await firstGate;
      },
      _testAfterOrderRecovery: async () => {
        activeSweeps--;
      },
    });

    await firstStarted;

    // Launch 3 additional simultaneous skipIfRunning:false callers while Sweep 1 is running
    const makeQueuedHook = () => ({
      skipIfRunning: false,
      _testOnSweepStart: async () => {
        totalExecutions++;
        activeSweeps++;
        maxConcurrentSweeps = Math.max(maxConcurrentSweeps, activeSweeps);
        await new Promise((r) => setTimeout(r, 20));
        activeSweeps--;
      },
    });

    const p2 = recoverPendingOrderRestorations(makeQueuedHook());
    const p3 = recoverPendingOrderRestorations(makeQueuedHook());
    const p4 = recoverPendingOrderRestorations(makeQueuedHook());

    // Release Sweep 1 (decrement activeSweeps cleanly when order finishes)
    releaseFirst();
    const results = await Promise.all([p1, p2, p3, p4]);

    assert.strictEqual(maxConcurrentSweeps, 1, "Sweeps MUST serialize strictly (maxConcurrentSweeps === 1)");
    assert.strictEqual(totalExecutions, 4);
    assert.strictEqual(results[0].recovered, 1);
    assert.strictEqual((await Product.findById(p._id)).stock, 13);
    assert.strictEqual((await Order.findById(ord._id)).stockRestorationStatus, "completed");
  });

  test("B6 (D1E). Legacy reconciliation transaction retry does not double-count report counters", async () => {
    const pRetry = await Product.create({
      name: "D1E-Leg-Retry-Prod",
      price: 60,
      stock: 20,
      status: "available",
      seller: farmerA._id,
    });
    const inserted = await Order.collection.insertOne({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "not_needed",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 180,
      totalAmount: 229,
      trackingId: `D1E-LEGRETRY-${Date.now()}`,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: pRetry._id,
          seller: farmerA._id,
          name: pRetry.name,
          quantity: 3,
          price: 60,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const report = await auditAndReconcileLegacyCancelledOrders({
      dryRun: false,
      approveRestoreOrderIds: [inserted.insertedId],
      _testSimulateTransientConflictOnce: true,
    });

    assert.strictEqual(report.reconciledOrdersCount, 1, "Transient retry must NOT double-count reconciledOrdersCount");
    assert.strictEqual(report.restoredOrdersCount, 1, "Transient retry must NOT double-count restoredOrdersCount");
    assert.strictEqual((await Product.findById(pRetry._id)).stock, 23, "Stock restored strictly once");
  });

  test("D1-D2 (D1E). Graceful shutdown waits bounded grace period for active sweep, rejects new sweeps, and handles timeout cleanly", async () => {
    const p = await Product.create({
      name: "D1E-Shutdown-Prod",
      price: 50,
      stock: 10,
      status: "available",
      seller: farmerA._id,
    });

    try {
      // D1: Active sweep finishes within grace window before DB close runs
      const ord1 = await Order.create({
        buyer: consumerUser._id,
        status: "cancelled",
        stockRestorationStatus: "pending",
        paymentStatus: "pending",
        subtotal: 100,
        totalAmount: 145,
        trackingId: `D1E-SD1-${Date.now()}`,
        items: [
          {
            product: p._id,
            seller: farmerA._id,
            name: p.name,
            quantity: 2,
            price: 50,
            fulfillmentStatus: "cancelled",
            stockRestorationState: "pending",
          },
        ],
      });

      let signalActive;
      const activeReady = new Promise((r) => {
        signalActive = r;
      });
      let releaseActive;
      const activeGate = new Promise((r) => {
        releaseActive = r;
      });

      const activeSweep = recoverPendingOrderRestorations({
        _ignoreShutdownForTest: true,
        _testOnSweepStart: async () => {
          signalActive();
          await activeGate;
        },
      });
      await activeReady;

      const miniServer = express().listen(0, "127.0.0.1");
      await new Promise((r) => miniServer.once("listening", r));
      let dbClosedCalled = false;
      let intervalCleared = false;
      let fakeInterval = setInterval(() => {}, 10000);

      const shutdown1 = createGracefulShutdownHandler({
        getIo: () => null,
        getServerInstance: () => miniServer,
        getRecoveryInterval: () => fakeInterval,
        clearRecoveryInterval: (iv) => {
          clearInterval(iv);
          fakeInterval = null;
          intervalCleared = true;
        },
        beginRecoveryShutdown,
        waitForActiveRecoverySweep,
        closeDatabase: async () => {
          dbClosedCalled = true;
        },
        recoveryGraceMs: 2000,
        forceTimeoutMs: 5000,
        exitProcess: () => {},
      });

      const shutdownDone1 = new Promise((resolve, reject) => {
        shutdown1("SIGTERM", (err, waitRes) => (err ? reject(err) : resolve(waitRes)));
      });

      // Verify new sweep refuses to start while shutting down
      const blockedDuringShutdown = await recoverPendingOrderRestorations();
      assert.strictEqual(blockedDuringShutdown.skipped, true);
      assert.strictEqual(blockedDuringShutdown.reason, "shutting_down");
      assert.strictEqual(intervalCleared, true);
      assert.strictEqual(dbClosedCalled, false, "DB MUST NOT close while active sweep still has grace time left");

      // Let active sweep complete within grace period (keeping shutdown completion allowed once active)
      releaseActive();
      await activeSweep;
      const waitRes1 = await shutdownDone1;
      assert.strictEqual(waitRes1.timedOut, false);
      assert.strictEqual(waitRes1.completed, true);
      assert.strictEqual(dbClosedCalled, true);
      resetRecoveryShutdownState();

      // Drain ord1 if it saw shuttingDown before loop iteration, proving full clean state reset works
      await recoverPendingOrderRestorations();
      assert.strictEqual((await Order.findById(ord1._id)).stockRestorationStatus, "completed");

      // D2: Graceful shutdown grace timeout expires cleanly when sweep stalls past graceMs
      let releaseStalled;
      const stalledGate = new Promise((r) => {
        releaseStalled = r;
      });
      let signalStalled;
      const stalledReady = new Promise((r) => {
        signalStalled = r;
      });

      const stalledSweep = recoverPendingOrderRestorations({
        _testOnSweepStart: async () => {
          signalStalled();
          await stalledGate;
        },
      });
      await stalledReady;

      const miniServer2 = express().listen(0, "127.0.0.1");
      await new Promise((r) => miniServer2.once("listening", r));
      let dbClosedOnTimeout = false;

      const shutdown2 = createGracefulShutdownHandler({
        getIo: () => null,
        getServerInstance: () => miniServer2,
        getRecoveryInterval: () => null,
        beginRecoveryShutdown,
        waitForActiveRecoverySweep,
        closeDatabase: async () => {
          dbClosedOnTimeout = true;
        },
        recoveryGraceMs: 100,
        forceTimeoutMs: 5000,
        exitProcess: () => {},
      });

      const startedClose = Date.now();
      const waitRes2 = await new Promise((resolve, reject) => {
        shutdown2("SIGINT", (err, waitRes) => (err ? reject(err) : resolve(waitRes)));
      });
      const elapsed = Date.now() - startedClose;

      assert.strictEqual(waitRes2.timedOut, true, "Grace timeout MUST trigger rather than hanging indefinitely");
      assert.strictEqual(dbClosedOnTimeout, true);
      assert.ok(elapsed < 1500, `Bounded shutdown took ${elapsed}ms`);

      releaseStalled();
      await stalledSweep.catch(() => {});
    } finally {
      resetRecoveryShutdownState();
    }
  });
});

describe("STANDALONE TOPOLOGY CHECKOUT FAIL-CLOSED ENFORCEMENT (Isolated Standalone Mongod)", () => {
  let saHarness;
  let baseUrl;
  let buyer, farmer, buyerToken, prod;

  before(async () => {
    saHarness = await startIsolatedStandaloneApp({
      dbName: "terrafresh_d1e_standalone_only",
      prefix: "terrafresh-sa-d1e-",
    });
    baseUrl = saHarness.baseUrl;

    assert.strictEqual(
      isTransactionSupportedTopology(),
      false,
      "Isolated harness MUST be genuine Standalone topology (transactionsSupported === false)"
    );

    farmer = await User.create({
      name: "SA Farmer",
      email: "sa_farmer@test.com",
      password: "Password123!",
      role: "farmer",
    });
    buyer = await User.create({
      name: "SA Consumer",
      email: "sa_consumer@test.com",
      password: "Password123!",
      role: "consumer",
    });
    buyerToken = jwt.sign({ id: buyer._id, role: "consumer" }, JWT_SECRET, { expiresIn: "1h" });

    prod = await Product.create({
      name: "D1E-SA-NoMutate-Prod",
      price: 99,
      stock: 10,
      status: "available",
      seller: farmer._id,
    });
  });

  after(async () => {
    if (saHarness) await saHarness.stop();
  });

  test("C6 (D1E). Standalone checkout fails closed (503 TRANSACTION_REQUIRED) with ZERO Product/Order mutations (no port 5000 dependency)", async () => {
    const beforeOrderCount = await Order.countDocuments();

    const res = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({
        items: [{ product: prod._id.toString(), quantity: 2 }],
        shippingAddress: { address: "Standalone Isolated St", phone: "9876543210" },
      }),
    });

    assert.strictEqual(res.status, 503);
    const body = await res.json();
    assert.strictEqual(body.code, "TRANSACTION_REQUIRED");
    assert.strictEqual((await Product.findById(prod._id)).stock, 10, "Product stock MUST remain untouched");
    assert.strictEqual(await Order.countDocuments(), beforeOrderCount, "Zero Orders may be created");
  });
});
