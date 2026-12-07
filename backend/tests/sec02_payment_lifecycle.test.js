import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockRestorationLedger from "../models/StockRestorationLedger.js";
import { startIsolatedReplicaSetApp } from "./helpers/rsTestServer.js";

dotenv.config();

let BASE_URL = "http://127.0.0.1:5000";

const createShipping = (name = "Test Buyer") => ({
  name,
  phone: "9876543210",
  address: "123 Farm Road",
  city: "Dehradun",
  state: "Uttarakhand",
  pincode: "248001",
});

const createDeferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe("SEC-02: Payment Lifecycle, Atomic Concurrency & Mock Gateway Mode", () => {
  let rsHarness = null;
  let buyerToken;
  let otherBuyerToken;
  let farmerToken;
  let adminToken;
  let buyerUser;
  let otherBuyerUser;
  let sellerUser;
  let adminUser;
  let testProduct;
  let createdOrderId;
  const cleanupOrderIds = [];

  const createApiOrder = async (paymentMethod = "UPI", qty = 1) => {
    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        items: [
          {
            product: testProduct._id.toString(),
            name: testProduct.name,
            quantity: qty,
            price: 350,
          },
        ],
        shippingAddress: createShipping(),
        paymentMethod,
      }),
    });
    assert.strictEqual(res.status, 201, `Order creation failed with ${res.status}`);
    const order = await res.json();
    cleanupOrderIds.push(order._id);
    return order;
  };

  before(async () => {
    let useLocalRs = true;
    try {
      const hRes = await fetch("http://127.0.0.1:5000/api/health");
      const hData = await hRes.json();
      if (hData.transactionsSupported === true) useLocalRs = false;
    } catch {
      useLocalRs = true;
    }

    if (useLocalRs) {
      rsHarness = await startIsolatedReplicaSetApp({ dbName: "terrafresh_sec02_rs" });
      BASE_URL = rsHarness.baseUrl;
    } else if (mongoose.connection.readyState === 0) {
      await mongoose.connect(
        process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market"
      );
    }

    const secret = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

    buyerUser = await User.create({
      name: "SEC02 Buyer",
      email: `sec02_buyer_${Date.now()}@test.com`,
      password: "Password123!",
      role: "consumer",
    });
    sellerUser = await User.create({
      name: "SEC02 Seller",
      email: `sec02_seller_${Date.now()}@test.com`,
      password: "Password123!",
      role: "farmer",
    });
    otherBuyerUser = await User.create({
      name: "Second Buyer",
      email: `sec02_buyer2_${Date.now()}@test.com`,
      password: "Password123!",
      role: "consumer",
    });
    adminUser = await User.create({
      name: "SEC02 Admin",
      email: `sec02_admin_${Date.now()}@test.com`,
      password: "Password123!",
      role: "admin",
    });

    buyerToken = jwt.sign({ id: buyerUser._id, role: buyerUser.role }, secret, { expiresIn: "1h" });
    otherBuyerToken = jwt.sign({ id: otherBuyerUser._id, role: otherBuyerUser.role }, secret, {
      expiresIn: "1h",
    });
    farmerToken = jwt.sign({ id: sellerUser._id, role: sellerUser.role }, secret, {
      expiresIn: "1h",
    });
    adminToken = jwt.sign({ id: adminUser._id, role: adminUser.role }, secret, {
      expiresIn: "1h",
    });

    testProduct = await Product.create({
      name: "SEC-02 Premium Organic Honey",
      category: "Organic",
      price: 350,
      stock: 100,
      unit: "jar",
      seller: sellerUser._id,
      status: "available",
      originState: "Uttarakhand",
    });
  });

  after(async () => {
    for (const oid of cleanupOrderIds) {
      await StockRestorationLedger.deleteMany({ order: oid });
      await Order.findByIdAndDelete(oid);
    }
    if (testProduct) await Product.findByIdAndDelete(testProduct._id);
    if (buyerUser) await User.findByIdAndDelete(buyerUser._id);
    if (otherBuyerUser) await User.findByIdAndDelete(otherBuyerUser._id);
    if (sellerUser) await User.findByIdAndDelete(sellerUser._id);
    if (adminUser) await User.findByIdAndDelete(adminUser._id);
    if (rsHarness) {
      await rsHarness.stop();
    } else {
      await mongoose.disconnect();
    }
  });

  test("1. Card/UPI orders are created with paymentStatus pending, NEVER prematurely completed", async () => {
    const orderData = await createApiOrder("UPI");
    createdOrderId = orderData._id;
    assert.strictEqual(
      orderData.paymentStatus,
      "pending",
      "Payment status must be 'pending' even though paymentMethod is UPI"
    );
  });

  test("2. Unauthorized consumer and non-buyer farmer cannot confirm another buyer's order (HTTP 403)", async () => {
    const resOther = await fetch(`${BASE_URL}/api/orders/${createdOrderId}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${otherBuyerToken}`,
      },
      body: JSON.stringify({ transactionId: "TXN-ATTACK-123", gateway: "MOCK_PAYMENT_GATEWAY" }),
    });
    assert.strictEqual(resOther.status, 403);

    const resFarmer = await fetch(`${BASE_URL}/api/orders/${createdOrderId}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${farmerToken}`,
      },
      body: JSON.stringify({ transactionId: "TXN-FARMER-ATTACK" }),
    });
    assert.strictEqual(resFarmer.status, 403);
  });

  test("3. Buyer confirms valid pending UPI order via mock gateway and persists authoritative metadata", async () => {
    const res = await fetch(`${BASE_URL}/api/orders/${createdOrderId}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ transactionId: "TXN-MOCK-VALID-999", gateway: "MOCK_PAYMENT_GATEWAY" }),
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.mode, "DEVELOPMENT_MOCK_SANDBOX");
    assert.strictEqual(data.gateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(data.order.paymentStatus, "completed");
    assert.strictEqual(data.order.status, "processing");
    assert.strictEqual(data.order.paymentGateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(data.order.isSimulatedPayment, true);
    assert.strictEqual(data.order.items[0].fulfillmentStatus, "processing");

    const myRes = await fetch(`${BASE_URL}/api/orders/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.strictEqual(myRes.status, 200);
    const myOrders = await myRes.json();
    const fetched = myOrders.find((o) => o._id === createdOrderId);
    assert.strictEqual(fetched.paymentGateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(fetched.isSimulatedPayment, true);
  });

  test("4. Client-supplied gateway or isSimulatedPayment cannot spoof real payment metadata", async () => {
    const created = await createApiOrder("cards");
    const confirmRes = await fetch(`${BASE_URL}/api/orders/${created._id}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        transactionId: "TXN-SPOOF-ATTEMPT",
        gateway: "RAZORPAY_LIVE",
        isSimulatedPayment: false,
      }),
    });
    assert.strictEqual(confirmRes.status, 200);
    const data = await confirmRes.json();
    assert.strictEqual(data.gateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(data.order.paymentGateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(data.order.isSimulatedPayment, true);
  });

  test("5. Already completed order returns HTTP 400 without overwriting existing metadata", async () => {
    const res = await fetch(`${BASE_URL}/api/orders/${createdOrderId}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ transactionId: "TXN-MOCK-DUPLICATE", gateway: "MOCK_PAYMENT_GATEWAY" }),
    });
    assert.strictEqual(res.status, 400);
    const dbDoc = await Order.findById(createdOrderId).lean();
    assert.strictEqual(dbDoc.paymentStatus, "completed");
    assert.strictEqual(dbDoc.paymentGateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(dbDoc.isSimulatedPayment, true);
  });

  test("6. Cancelled order cannot receive payment confirmation (HTTP 400, zero mutations)", async () => {
    const created = await createApiOrder("UPI");
    const cancelRes = await fetch(`${BASE_URL}/api/orders/${created._id}/cancel`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.strictEqual(cancelRes.status, 200);
    const stockAfterCancel = (await Product.findById(testProduct._id).lean()).stock;

    const confirmRes = await fetch(`${BASE_URL}/api/orders/${created._id}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ transactionId: "TXN-CANCELLED-PAY" }),
    });
    assert.strictEqual(confirmRes.status, 400);

    const dbOrder = await Order.findById(created._id).lean();
    assert.strictEqual(dbOrder.status, "cancelled");
    assert.strictEqual(dbOrder.paymentStatus, "pending");
    assert.strictEqual(dbOrder.paymentGateway, null);
    assert.strictEqual(dbOrder.isSimulatedPayment, null);
    assert.strictEqual(dbOrder.items[0].fulfillmentStatus, "cancelled");
    assert.strictEqual((await Product.findById(testProduct._id).lean()).stock, stockAfterCancel);
  });

  test("7. Refunded and failed orders cannot be confirmed or reconfirmed (HTTP 400, zero mutations)", async () => {
    const refundedOrder = await Order.create({
      buyer: buyerUser._id,
      items: [{ product: testProduct._id, seller: sellerUser._id, name: testProduct.name, quantity: 1, price: 350, fulfillmentStatus: "cancelled" }],
      subtotal: 350,
      tax: 17.5,
      deliveryFee: 40,
      platformFee: 8.75,
      totalAmount: 407.5,
      shippingAddress: createShipping(),
      status: "cancelled",
      paymentMethod: "UPI",
      paymentStatus: "refunded",
      trackingId: `TF-ORD-REF-${Date.now()}`,
    });
    cleanupOrderIds.push(refundedOrder._id.toString());

    const refRes = await fetch(`${BASE_URL}/api/orders/${refundedOrder._id}/confirm-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({}),
    });
    assert.strictEqual(refRes.status, 400);
    const dbRef = await Order.findById(refundedOrder._id).lean();
    assert.strictEqual(dbRef.paymentStatus, "refunded");

    const failedOrder = await Order.create({
      buyer: buyerUser._id,
      items: [{ product: testProduct._id, seller: sellerUser._id, name: testProduct.name, quantity: 1, price: 350 }],
      subtotal: 350,
      tax: 17.5,
      deliveryFee: 40,
      platformFee: 8.75,
      totalAmount: 407.5,
      shippingAddress: createShipping(),
      status: "pending",
      paymentMethod: "UPI",
      paymentStatus: "failed",
      trackingId: `TF-ORD-FAIL-${Date.now()}`,
    });
    cleanupOrderIds.push(failedOrder._id.toString());

    const failRes = await fetch(`${BASE_URL}/api/orders/${failedOrder._id}/confirm-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({}),
    });
    assert.strictEqual(failRes.status, 400);
    const dbFail = await Order.findById(failedOrder._id).lean();
    assert.strictEqual(dbFail.paymentStatus, "failed");
    assert.strictEqual(dbFail.paymentGateway, null);
    assert.strictEqual(dbFail.isSimulatedPayment, null);
  });

  test("8. COD orders reject /confirm-payment (HTTP 400) while preserving legitimate COD fulfillment & admin collection", async () => {
    const codOrder = await createApiOrder("cod");
    assert.strictEqual(codOrder.paymentStatus, "pending");
    assert.strictEqual(codOrder.paymentGateway, null);
    assert.strictEqual(codOrder.isSimulatedPayment, null);

    const confirmCodRes = await fetch(`${BASE_URL}/api/orders/${codOrder._id}/confirm-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ gateway: "MOCK_PAYMENT_GATEWAY" }),
    });
    assert.strictEqual(confirmCodRes.status, 400);

    const afterReject = await Order.findById(codOrder._id).lean();
    assert.strictEqual(afterReject.paymentStatus, "pending");
    assert.strictEqual(afterReject.status, "pending");
    assert.strictEqual(afterReject.paymentGateway, null);
    assert.strictEqual(afterReject.isSimulatedPayment, null);

    // Legitimate COD workflow: farmer fulfills & admin marks COD collected via /status
    const fulfillRes = await fetch(`${BASE_URL}/api/orders/${codOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(fulfillRes.status, 200);

    const adminCollectRes = await fetch(`${BASE_URL}/api/orders/${codOrder._id}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: "delivered", paymentStatus: "completed" }),
    });
    assert.strictEqual(adminCollectRes.status, 200);
    const collected = await adminCollectRes.json();
    assert.strictEqual(collected.paymentStatus, "completed");
    assert.strictEqual(collected.paymentGateway, null);
    assert.strictEqual(collected.isSimulatedPayment, null);
  });

  test("9. Missing, empty, or unsupported paymentMethod and invalid lifecycle states reject confirmation (HTTP 400)", async () => {
    for (const badMethod of [null, "", "CRYPTO", "WALLET"]) {
      const badDoc = await Order.create({
        buyer: buyerUser._id,
        items: [{ product: testProduct._id, seller: sellerUser._id, name: testProduct.name, quantity: 1, price: 350 }],
        subtotal: 350,
        tax: 17.5,
        deliveryFee: 40,
        platformFee: 8.75,
        totalAmount: 407.5,
        shippingAddress: createShipping(),
        status: "pending",
        paymentMethod: badMethod,
        paymentStatus: "pending",
        trackingId: `TF-ORD-BADM-${Date.now()}-${Math.random()}`,
      });
      cleanupOrderIds.push(badDoc._id.toString());

      const res = await fetch(`${BASE_URL}/api/orders/${badDoc._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({}),
      });
      assert.strictEqual(res.status, 400, `Expected 400 for paymentMethod=${badMethod}`);
      const persisted = await Order.findById(badDoc._id).lean();
      assert.strictEqual(persisted.paymentStatus, "pending");
      assert.strictEqual(persisted.paymentGateway, null);
    }

    for (const invalidStatus of ["shipped", "delivered", "completed"]) {
      const stateDoc = await Order.create({
        buyer: buyerUser._id,
        items: [{ product: testProduct._id, seller: sellerUser._id, name: testProduct.name, quantity: 1, price: 350 }],
        subtotal: 350,
        tax: 17.5,
        deliveryFee: 40,
        platformFee: 8.75,
        totalAmount: 407.5,
        shippingAddress: createShipping(),
        status: invalidStatus,
        paymentMethod: "UPI",
        paymentStatus: "pending",
        trackingId: `TF-ORD-ST-${Date.now()}-${Math.random()}`,
      });
      cleanupOrderIds.push(stateDoc._id.toString());

      const res = await fetch(`${BASE_URL}/api/orders/${stateDoc._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({}),
      });
      assert.strictEqual(res.status, 400, `Expected 400 for order status=${invalidStatus}`);
      const persisted = await Order.findById(stateDoc._id).lean();
      assert.strictEqual(persisted.paymentStatus, "pending");
    }
  });

  test("10. Item fulfillment statuses (e.g. shipped/processing) are NOT overwritten when confirming pending payment", async () => {
    const mixedOrder = await Order.create({
      buyer: buyerUser._id,
      items: [
        { product: testProduct._id, seller: sellerUser._id, name: "Item Shipped", quantity: 1, price: 200, fulfillmentStatus: "shipped" },
        { product: testProduct._id, seller: sellerUser._id, name: "Item Pending", quantity: 1, price: 150, fulfillmentStatus: "pending" },
      ],
      subtotal: 350,
      tax: 17.5,
      deliveryFee: 40,
      platformFee: 8.75,
      totalAmount: 407.5,
      shippingAddress: createShipping(),
      status: "processing",
      paymentMethod: "UPI",
      paymentStatus: "pending",
      trackingId: `TF-ORD-MIX-${Date.now()}`,
    });
    cleanupOrderIds.push(mixedOrder._id.toString());

    const res = await fetch(`${BASE_URL}/api/orders/${mixedOrder._id}/confirm-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 200);
    const dbDoc = await Order.findById(mixedOrder._id).lean();
    assert.strictEqual(dbDoc.paymentStatus, "completed");
    assert.strictEqual(dbDoc.status, "processing");
    assert.strictEqual(dbDoc.items[0].fulfillmentStatus, "shipped", "Shipped item must remain shipped");
    assert.strictEqual(dbDoc.items[1].fulfillmentStatus, "pending", "Non-pending parent status preserves item states");
  });

  test("11. Concurrent duplicate payment confirmations yield at most one HTTP 200 and one state transition", async () => {
    const order = await createApiOrder("NETBANKING", 2);
    const [r1, r2] = await Promise.all([
      fetch(`${BASE_URL}/api/orders/${order._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ transactionId: "TXN-RACE-1" }),
      }),
      fetch(`${BASE_URL}/api/orders/${order._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ transactionId: "TXN-RACE-2" }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.strictEqual(statuses.filter((s) => s === 200).length, 1, `Expected one 200, got ${statuses}`);
    assert.ok(statuses[1] === 400 || statuses[1] === 409, `Expected 400/409 for loser, got ${statuses}`);

    const dbDoc = await Order.findById(order._id).lean();
    assert.strictEqual(dbDoc.paymentStatus, "completed");
    assert.strictEqual(dbDoc.paymentGateway, "MOCK_PAYMENT_GATEWAY");
    assert.strictEqual(dbDoc.isSimulatedPayment, true);
  });

  test("12. Scenario A (Deterministic barrier): Cancellation wins -> stale confirmPayment is rejected without corrupting cancelled order or stock", async () => {
    const stockBefore = (await Product.findById(testProduct._id).lean()).stock;
    const order = await createApiOrder("UPI", 3);
    assert.strictEqual((await Product.findById(testProduct._id).lean()).stock, stockBefore - 3);

    const confirmReadBarrier = createDeferred();
    const cancelCommittedBarrier = createDeferred();
    const origFindById = Order.findById.bind(Order);
    let interceptedConfirmRead = false;

    Order.findById = (id, ...rest) => {
      const q = origFindById(id, ...rest);
      const isTarget = id?.toString() === order._id.toString();
      if (isTarget && !interceptedConfirmRead) {
        interceptedConfirmRead = true;
        // Delay ONLY the initial confirmPayment read resolution until cancellation finishes
        const origLean = q.lean.bind(q);
        q.lean = async () => {
          const doc = await origLean();
          confirmReadBarrier.resolve();
          await cancelCommittedBarrier.promise;
          return doc;
        };
      }
      return q;
    };

    try {
      const confirmPromise = fetch(`${BASE_URL}/api/orders/${order._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ transactionId: "TXN-RACE-CANCEL-WINS" }),
      });

      // Wait until confirmPayment holds the stale pending snapshot
      await confirmReadBarrier.promise;

      const cancelRes = await fetch(`${BASE_URL}/api/orders/${order._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      assert.strictEqual(cancelRes.status, 200);
      cancelCommittedBarrier.resolve();

      const confirmRes = await confirmPromise;
      assert.ok(confirmRes.status === 400 || confirmRes.status === 409, `Expected 400/409, got ${confirmRes.status}`);

      const finalOrder = await Order.findById(order._id).lean();
      assert.strictEqual(finalOrder.status, "cancelled");
      assert.strictEqual(finalOrder.paymentStatus, "pending");
      assert.strictEqual(finalOrder.paymentGateway, null);
      assert.strictEqual(finalOrder.isSimulatedPayment, null);
      assert.strictEqual(finalOrder.stockRestorationStatus, "completed");
      assert.strictEqual(finalOrder.items[0].fulfillmentStatus, "cancelled");
      assert.strictEqual((await Product.findById(testProduct._id).lean()).stock, stockBefore);
    } finally {
      Order.findById = origFindById;
    }
  });

  test("13. Scenario B (Deterministic barrier): Payment wins -> concurrent cancellation transitions paymentStatus to refunded and restores stock once", async () => {
    const stockBefore = (await Product.findById(testProduct._id).lean()).stock;
    const order = await createApiOrder("UPI", 2);
    assert.strictEqual((await Product.findById(testProduct._id).lean()).stock, stockBefore - 2);

    const cancelReadBarrier = createDeferred();
    const confirmCommittedBarrier = createDeferred();
    const origFindById = Order.findById.bind(Order);
    let interceptedCancelRead = false;

    Order.findById = (id, ...rest) => {
      const q = origFindById(id, ...rest);
      const isTarget = id?.toString() === order._id.toString();
      // cancelMyOrder calls Order.findById(id).lean() with no projection/session args
      if (isTarget && rest.length === 0 && !interceptedCancelRead) {
        interceptedCancelRead = true;
        const origLean = q.lean.bind(q);
        q.lean = async () => {
          const doc = await origLean();
          cancelReadBarrier.resolve();
          await confirmCommittedBarrier.promise;
          return doc;
        };
      }
      return q;
    };

    try {
      const cancelPromise = fetch(`${BASE_URL}/api/orders/${order._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${buyerToken}` },
      });

      // Wait until cancelMyOrder has read stale paymentStatus="pending"
      await cancelReadBarrier.promise;

      const confirmRes = await fetch(`${BASE_URL}/api/orders/${order._id}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ transactionId: "TXN-RACE-PAY-WINS" }),
      });
      assert.strictEqual(confirmRes.status, 200);
      confirmCommittedBarrier.resolve();

      const cancelRes = await cancelPromise;
      assert.strictEqual(cancelRes.status, 200);
      const cancelBody = await cancelRes.json();
      assert.strictEqual(cancelBody.order.status, "cancelled");
      assert.strictEqual(cancelBody.order.paymentStatus, "refunded");

      const finalOrder = await Order.findById(order._id).lean();
      assert.strictEqual(finalOrder.status, "cancelled");
      assert.strictEqual(finalOrder.paymentStatus, "refunded");
      assert.strictEqual(finalOrder.paymentGateway, "MOCK_PAYMENT_GATEWAY");
      assert.strictEqual(finalOrder.isSimulatedPayment, true);
      assert.strictEqual(finalOrder.stockRestorationStatus, "completed");
      assert.strictEqual(finalOrder.items[0].fulfillmentStatus, "cancelled");
      assert.strictEqual((await Product.findById(testProduct._id).lean()).stock, stockBefore);
    } finally {
      Order.findById = origFindById;
    }
  });

  test("14. Historical orders without payment metadata remain readable without fabricating metadata", async () => {
    const legacyDoc = await Order.create({
      buyer: buyerUser._id,
      items: [{ product: testProduct._id, seller: sellerUser._id, name: testProduct.name, quantity: 1, price: 350 }],
      subtotal: 350,
      tax: 17.5,
      deliveryFee: 40,
      platformFee: 8.75,
      totalAmount: 407.5,
      shippingAddress: createShipping("Legacy Buyer"),
      status: "delivered",
      paymentMethod: "UPI",
      paymentStatus: "completed",
      trackingId: `TF-ORD-LEGACY-${Date.now()}`,
    });
    await Order.collection.updateOne(
      { _id: legacyDoc._id },
      { $unset: { paymentGateway: "", isSimulatedPayment: "" } }
    );
    cleanupOrderIds.push(legacyDoc._id.toString());

    const myRes = await fetch(`${BASE_URL}/api/orders/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.strictEqual(myRes.status, 200);
    const myOrders = await myRes.json();
    const fetchedLegacy = myOrders.find((o) => o._id === legacyDoc._id.toString());
    assert.ok(fetchedLegacy, "Historical order without metadata must remain readable");
    assert.strictEqual(fetchedLegacy.paymentStatus, "completed");
    assert.strictEqual(fetchedLegacy.paymentGateway ?? null, null);
    assert.strictEqual(fetchedLegacy.isSimulatedPayment ?? null, null);
    assert.notStrictEqual(fetchedLegacy.isSimulatedPayment, false);
  });
});
