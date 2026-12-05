import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import {
  deriveAggregateOrderStatus,
  restoreProductStockIdempotent,
  recoverOrderStockRestoration,
  syncOrderAggregateStatus,
} from "../controllers/orderController.js";
import {
  isItemOwnedByFarmer,
  computeFarmerMetrics,
  computeWeeklyRevenueTrend,
} from "../../frontent/src/utils/farmerAnalytics.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";

describe("PHASE 8C STEP 4D-D: Farmer Orders Isolation & Independent Fulfillment", () => {
  let farmerA, farmerB, farmerC, consumerUser, adminUser;
  let farmerAToken, farmerBToken, farmerCToken, consumerToken, adminToken;
  let prodA, prodB, prodDeleted;
  const createdOrderIds = [];
  const createdProductIds = [];

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(
        process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market"
      );
    }

    const secret = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

    farmerA = await User.findOne({ email: "rajesh@farm.com" });
    farmerB = await User.findOne({ email: "ramesh@farm.com" });
    farmerC = await User.findOne({ email: "suresh@farm.com" });
    consumerUser = await User.findOne({ role: "consumer" });
    adminUser = await User.findOne({ role: "admin" });

    assert.ok(farmerA, "Farmer A must exist");
    assert.ok(farmerB, "Farmer B must exist");
    assert.ok(farmerC, "Farmer C must exist");
    assert.ok(consumerUser, "Consumer must exist");
    assert.ok(adminUser, "Admin must exist");

    farmerAToken = jwt.sign({ id: farmerA._id, role: farmerA.role }, secret, { expiresIn: "1h" });
    farmerBToken = jwt.sign({ id: farmerB._id, role: farmerB.role }, secret, { expiresIn: "1h" });
    farmerCToken = jwt.sign({ id: farmerC._id, role: farmerC.role }, secret, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: consumerUser._id, role: consumerUser.role }, secret, {
      expiresIn: "1h",
    });
    adminToken = jwt.sign({ id: adminUser._id, role: adminUser.role }, secret, { expiresIn: "1h" });

    await Product.deleteMany({ name: /^TEST-4DD-/ });
    await Order.deleteMany({ trackingId: /^TF-4DD-/ });

    prodA = await Product.create({
      name: "TEST-4DD-Tomatoes-A",
      category: "Vegetables",
      price: 45,
      stock: 50,
      unit: "kg",
      seller: farmerA._id,
      status: "available",
      isTest: true,
    });

    prodB = await Product.create({
      name: "TEST-4DD-Wheat-B",
      category: "Grains",
      price: 80,
      stock: 40,
      unit: "kg",
      seller: farmerB._id,
      status: "available",
      isTest: true,
    });

    prodDeleted = await Product.create({
      name: "TEST-4DD-Deleted-A",
      category: "Fruits",
      price: 120,
      stock: 10,
      unit: "kg",
      seller: farmerA._id,
      status: "available",
      isTest: true,
    });

    createdProductIds.push(prodA._id, prodB._id);
  });

  after(async () => {
    if (createdOrderIds.length > 0) {
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
    }
    await Order.deleteMany({ trackingId: /^TF-4DD-/ });
    if (createdProductIds.length > 0) {
      await Product.deleteMany({ _id: { $in: createdProductIds } });
    }
    await Product.deleteMany({ name: /^TEST-4DD-/ });
    await mongoose.disconnect();
  });

  test("1. Aggregate status derivation handles all deterministic states cleanly", () => {
    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "pending",
        items: [{ fulfillmentStatus: "pending" }, { fulfillmentStatus: "pending" }],
      }),
      "pending"
    );

    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "pending",
        items: [{ fulfillmentStatus: "pending" }, { fulfillmentStatus: "processing" }],
      }),
      "processing"
    );

    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "processing",
        items: [{ fulfillmentStatus: "processing" }, { fulfillmentStatus: "shipped" }],
      }),
      "shipped"
    );

    // CRITICAL: mixed shipped + delivered MUST NOT mark order delivered while active item remains undelivered
    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "shipped",
        items: [{ fulfillmentStatus: "shipped" }, { fulfillmentStatus: "delivered" }],
      }),
      "shipped"
    );

    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "shipped",
        paymentStatus: "pending",
        items: [{ fulfillmentStatus: "delivered" }, { fulfillmentStatus: "delivered" }],
      }),
      "delivered"
    );

    // Preserves completed only when previously completed and paymentStatus === completed
    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "completed",
        paymentStatus: "completed",
        items: [{ fulfillmentStatus: "delivered" }],
      }),
      "completed"
    );

    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "pending",
        items: [{ fulfillmentStatus: "cancelled" }, { fulfillmentStatus: "cancelled" }],
      }),
      "cancelled"
    );

    assert.strictEqual(
      deriveAggregateOrderStatus({
        status: "processing",
        items: [{ fulfillmentStatus: "cancelled" }, { fulfillmentStatus: "delivered" }],
      }),
      "delivered"
    );
  });

  test("2. Multi-seller read isolation: Farmer A & Farmer B see only own items, subtotals, and zero foreign seller PII", async () => {
    const multiOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 3,
          price: 45, // 135
          unit: "kg",
          fulfillmentStatus: "pending",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 2,
          price: 80, // 160
          unit: "kg",
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 295,
      tax: 14.75,
      deliveryFee: 40,
      platformFee: 7.38,
      totalAmount: 349.75,
      shippingAddress: {
        name: "Test Buyer",
        phone: "9876543210",
        email: "buyer@secret.com",
        address: "100 Farm Lane",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-MULTI-${Date.now()}`,
    });
    createdOrderIds.push(multiOrder._id);

    // Farmer A list endpoint
    const resListA = await fetch(`${BASE_URL}/api/orders/farmer`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(resListA.status, 200);
    const listA = await resListA.json();
    const orderViewA = listA.find((o) => o._id === multiOrder._id.toString());
    assert.ok(orderViewA, "Farmer A should see the multi-seller order");
    assert.strictEqual(orderViewA.items.length, 1, "Farmer A must see ONLY 1 item");
    assert.strictEqual(orderViewA.items[0].name, prodA.name);
    assert.strictEqual(orderViewA.farmerSubtotal, 135, "Farmer A subtotal must be 3 * 45 = 135");
    assert.strictEqual(orderViewA.isMultiSeller, true);
    assert.strictEqual(orderViewA.totalAmount, undefined, "Whole-cart totalAmount must be excluded");
    assert.strictEqual(orderViewA.deliveryFee, undefined, "deliveryFee must be excluded");
    assert.strictEqual(orderViewA.tax, undefined, "tax must be excluded");
    assert.strictEqual(orderViewA.platformFee, undefined, "platformFee must be excluded");

    // Farmer B detail endpoint
    const resDetailB = await fetch(`${BASE_URL}/api/orders/${multiOrder._id}`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    assert.strictEqual(resDetailB.status, 200);
    const orderViewB = await resDetailB.json();
    assert.strictEqual(orderViewB.items.length, 1, "Farmer B must see ONLY 1 item");
    assert.strictEqual(orderViewB.items[0].name, prodB.name);
    assert.strictEqual(orderViewB.farmerSubtotal, 160, "Farmer B subtotal must be 2 * 80 = 160");
    assert.strictEqual(orderViewB.totalAmount, undefined);

    // Non-owner Farmer C cannot view this order
    const resDetailC = await fetch(`${BASE_URL}/api/orders/${multiOrder._id}`, {
      headers: { Authorization: `Bearer ${farmerCToken}` },
    });
    assert.strictEqual(resDetailC.status, 403);
  });

  test("3. Independent multi-seller fulfillment, forward transitions, and cross-seller protection", async () => {
    const order = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 2,
          price: 45,
          unit: "kg",
          fulfillmentStatus: "pending",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 1,
          price: 80,
          unit: "kg",
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 170,
      totalAmount: 218.5,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-IND-${Date.now()}`,
    });
    createdOrderIds.push(order._id);

    // Farmer C (not in order) rejected with 403
    const resC = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerCToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(resC.status, 403);

    // Invalid jump pending -> delivered rejected with 400
    const resJump = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "delivered" }),
    });
    assert.strictEqual(resJump.status, 400);

    // Farmer A advances pending -> processing -> shipped -> delivered
    const step1 = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(step1.status, 200);
    const d1 = await step1.json();
    assert.strictEqual(d1.farmerStatus, "processing");
    assert.strictEqual(d1.status, "processing");

    // Verify Farmer B's item in DB remained pending!
    let rawDb = await Order.findById(order._id).lean();
    assert.strictEqual(rawDb.items[1].fulfillmentStatus, "pending", "Farmer B item must remain pending");

    // Backward transition processing -> pending rejected
    const resBack = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "pending" }),
    });
    assert.strictEqual(resBack.status, 400);

    const step2 = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "shipped" }),
    });
    assert.strictEqual(step2.status, 200);

    const step3 = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "delivered" }),
    });
    assert.strictEqual(step3.status, 200);
    const d3 = await step3.json();
    assert.strictEqual(d3.farmerStatus, "delivered");
    // Aggregate status MUST be 'shipped' (NOT 'delivered') because Farmer B is still 'pending'!
    assert.strictEqual(d3.status, "shipped");

    // Farmer B fulfills their item too -> aggregate becomes 'delivered'
    await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerBToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerBToken}` },
      body: JSON.stringify({ fulfillmentStatus: "shipped" }),
    });
    const finalB = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerBToken}` },
      body: JSON.stringify({ fulfillmentStatus: "delivered" }),
    });
    assert.strictEqual(finalB.status, 200);
    const dfB = await finalB.json();
    assert.strictEqual(dfB.farmerStatus, "delivered");
    assert.strictEqual(dfB.status, "delivered");
  });

  test("4. Client payload tampering is strictly rejected without mutating ownership, financials, or paymentStatus", async () => {
    const order = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 1,
          price: 45,
          unit: "kg",
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 45,
      totalAmount: 87.25,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-TAMP-${Date.now()}`,
    });
    createdOrderIds.push(order._id);

    const res = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({
        fulfillmentStatus: "processing",
        paymentStatus: "completed",
        seller: farmerB._id.toString(),
        status: "delivered",
        price: 9999,
        totalAmount: 99999,
      }),
    });

    assert.strictEqual(res.status, 400);
    const raw = await Order.findById(order._id).lean();
    assert.strictEqual(raw.paymentStatus, "pending");
    assert.strictEqual(raw.items[0].seller.toString(), farmerA._id.toString());
    assert.strictEqual(raw.items[0].price, 45);
    assert.strictEqual(raw.totalAmount, 87.25);
    assert.strictEqual(raw.status, "pending");
  });

  test("5. Prepaid payment gate blocks fulfillment until paid; COD fulfills while paymentStatus pending", async () => {
    const upiOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 2,
          price: 45,
          unit: "kg",
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 90,
      totalAmount: 134.5,
      status: "pending",
      paymentMethod: "UPI",
      paymentStatus: "pending",
      trackingId: `TF-4DD-UPI-${Date.now()}`,
    });
    createdOrderIds.push(upiOrder._id);

    // Unpaid UPI order blocked from starting fulfillment
    const blockedRes = await fetch(`${BASE_URL}/api/orders/${upiOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(blockedRes.status, 400);

    // Buyer confirms payment (transitions pending -> processing, paymentStatus -> completed)
    const payRes = await fetch(`${BASE_URL}/api/orders/${upiOrder._id}/confirm-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({ transactionId: "TXN-4DD-999" }),
    });
    assert.strictEqual(payRes.status, 200);

    // Now Farmer A can advance processing -> shipped
    const shipRes = await fetch(`${BASE_URL}/api/orders/${upiOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "shipped" }),
    });
    assert.strictEqual(shipRes.status, 200);
    const shipData = await shipRes.json();
    assert.strictEqual(shipData.farmerStatus, "shipped");
    assert.strictEqual(shipData.paymentStatus, "completed");
  });

  test("6. Concurrent fulfillment requests cannot corrupt state or double-transition", async () => {
    const order = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 1,
          price: 45,
          unit: "kg",
          fulfillmentStatus: "pending",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 1,
          price: 80,
          unit: "kg",
          fulfillmentStatus: "processing",
        },
      ],
      subtotal: 125,
      totalAmount: 171.25,
      status: "processing",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-CONC-${Date.now()}`,
    });
    createdOrderIds.push(order._id);

    // 6a: Two identical concurrent requests from Farmer A (only 1 succeeds with 200, other fails cleanly)
    const [r1, r2] = await Promise.all([
      fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
        body: JSON.stringify({ fulfillmentStatus: "processing" }),
      }),
      fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
        body: JSON.stringify({ fulfillmentStatus: "processing" }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.strictEqual(statuses[0], 200, "Exactly one concurrent request must succeed");
    assert.ok([400, 409].includes(statuses[1]), "Second concurrent request must reject cleanly");

    // 6b: Simultaneous cross-seller updates (Farmer A processing->shipped AND Farmer B processing->shipped)
    const [resA, resB] = await Promise.all([
      fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
        body: JSON.stringify({ fulfillmentStatus: "shipped" }),
      }),
      fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerBToken}` },
        body: JSON.stringify({ fulfillmentStatus: "shipped" }),
      }),
    ]);

    assert.strictEqual(resA.status, 200);
    assert.strictEqual(resB.status, 200);
    const dbAfter = await Order.findById(order._id).lean();
    assert.strictEqual(dbAfter.items[0].fulfillmentStatus, "shipped");
    assert.strictEqual(dbAfter.items[1].fulfillmentStatus, "shipped");
    assert.strictEqual(dbAfter.status, "shipped");
  });

  test("7. Standalone cancellation safely rejects eligible orders before mutation (503) and still rejects shipped cancellation (400)", async () => {
    const startStockA = (await Product.findById(prodA._id)).stock;
    const startStockB = (await Product.findById(prodB._id)).stock;

    // Simulate stock already deducted on checkout
    await Product.findByIdAndUpdate(prodA._id, { $inc: { stock: -3 } });
    await Product.findByIdAndUpdate(prodB._id, { $inc: { stock: -2 } });

    const cancelOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 3,
          price: 45,
          fulfillmentStatus: "processing",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 2,
          price: 80,
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 295,
      totalAmount: 349.75,
      status: "processing",
      paymentMethod: "UPI",
      paymentStatus: "completed",
      trackingId: `TF-4DD-CANC-${Date.now()}`,
    });
    createdOrderIds.push(cancelOrder._id);

    // On standalone MongoDB, cancellation MUST fail closed (503 TRANSACTION_REQUIRED) BEFORE any mutation!
    const [c1, c2] = await Promise.all([
      fetch(`${BASE_URL}/api/orders/${cancelOrder._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${consumerToken}` },
      }),
      fetch(`${BASE_URL}/api/orders/${cancelOrder._id}/cancel`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${consumerToken}` },
      }),
    ]);

    assert.strictEqual(c1.status, 503);
    assert.strictEqual(c2.status, 503);
    const errPayload = await c1.json();
    assert.strictEqual(errPayload.code, "TRANSACTION_REQUIRED");

    // Verify ZERO mutation on Order and ZERO mutation on Product stock
    assert.strictEqual((await Product.findById(prodA._id)).stock, startStockA - 3);
    assert.strictEqual((await Product.findById(prodB._id)).stock, startStockB - 2);
    const dbUnchanged = await Order.findById(cancelOrder._id).lean();
    assert.strictEqual(dbUnchanged.status, "processing");
    assert.strictEqual(dbUnchanged.paymentStatus, "completed");
    assert.strictEqual(dbUnchanged.stockRestorationStatus, "not_needed");

    // Restore test stock cleanly
    await Product.findByIdAndUpdate(prodA._id, { $inc: { stock: 3 } });
    await Product.findByIdAndUpdate(prodB._id, { $inc: { stock: 2 } });

    // Cancellation AFTER Farmer A ships an item MUST STILL BE REJECTED at validation (400)
    const shippedOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 2,
          price: 45,
          fulfillmentStatus: "shipped",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 2,
          price: 80,
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 250,
      totalAmount: 302.5,
      status: "shipped",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-SHIPCANC-${Date.now()}`,
    });
    createdOrderIds.push(shippedOrder._id);

    const rejectBuyerCancel = await fetch(`${BASE_URL}/api/orders/${shippedOrder._id}/cancel`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(rejectBuyerCancel.status, 400);

    const rejectAdminCancel = await fetch(`${BASE_URL}/api/orders/${shippedOrder._id}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.strictEqual(rejectAdminCancel.status, 400);

    assert.strictEqual((await Product.findById(prodA._id)).stock, startStockA);
    assert.strictEqual((await Product.findById(prodB._id)).stock, startStockB);
  });

  test("8. Legacy orders without fulfillmentStatus/item.seller and deleted product references work safely", async () => {
    // 8a: Insert raw legacy BSON document lacking fulfillmentStatus AND item.seller
    const rawInsert = await Order.collection.insertOne({
      buyer: consumerUser._id,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: prodA._id, // No seller field on item (like seeder.js)
          name: prodA.name,
          quantity: 2,
          price: 45,
          unit: "kg",
        },
        {
          _id: new mongoose.Types.ObjectId(),
          product: prodB._id,
          name: prodB.name,
          quantity: 1,
          price: 80,
          unit: "kg",
        },
      ],
      subtotal: 170,
      totalAmount: 218.5,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-LEG-${Date.now()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdOrderIds.push(rawInsert.insertedId);

    // Farmer A fulfills their legacy item -> Farmer B's legacy item MUST stay 'pending'
    const resLegA = await fetch(`${BASE_URL}/api/orders/${rawInsert.insertedId}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(resLegA.status, 200);
    const legDataA = await resLegA.json();
    assert.strictEqual(legDataA.items.length, 1);
    assert.strictEqual(legDataA.farmerStatus, "processing");

    // Verify Farmer B still sees 'pending' on their legacy item!
    const resLegB = await fetch(`${BASE_URL}/api/orders/${rawInsert.insertedId}`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    assert.strictEqual(resLegB.status, 200);
    const legDataB = await resLegB.json();
    assert.strictEqual(legDataB.items.length, 1);
    assert.strictEqual(legDataB.farmerStatus, "pending");

    // 8b: Deleted product reference on stored order snapshot does NOT crash read API
    const deletedProdOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodDeleted._id,
          seller: farmerA._id,
          name: "Historical Snapshot Fruit",
          quantity: 2,
          price: 120,
          unit: "kg",
          fulfillmentStatus: "delivered",
        },
      ],
      subtotal: 240,
      totalAmount: 292,
      status: "delivered",
      paymentMethod: "COD",
      paymentStatus: "completed",
      trackingId: `TF-4DD-DELPROD-${Date.now()}`,
    });
    createdOrderIds.push(deletedProdOrder._id);

    // Delete the underlying product from DB
    await Product.findByIdAndDelete(prodDeleted._id);

    const resDel = await fetch(`${BASE_URL}/api/orders/${deletedProdOrder._id}`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(resDel.status, 200);
    const delView = await resDel.json();
    assert.strictEqual(delView.items.length, 1);
    assert.strictEqual(delView.items[0].name, "Historical Snapshot Fruit");
    assert.strictEqual(delView.farmerSubtotal, 240);
  });

  test("9. Consumer and Admin access boundaries on farmer endpoints", async () => {
    const order = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 1,
          price: 45,
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 45,
      totalAmount: 87.25,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-ROLE-${Date.now()}`,
    });
    createdOrderIds.push(order._id);

    // Consumer cannot list farmer orders
    const consList = await fetch(`${BASE_URL}/api/orders/farmer`, {
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(consList.status, 403);

    // Consumer cannot fulfill order
    const consFulfill = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(consFulfill.status, 403);

    // Admin cannot call farmer-only item fulfillment endpoint (Admin uses /status)
    const adminFulfill = await fetch(`${BASE_URL}/api/orders/${order._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing" }),
    });
    assert.strictEqual(adminFulfill.status, 403);
  });

  test("10. Analytics compatibility classifies multi-seller item fulfillment accurately", () => {
    const todayIso = new Date().toISOString();
    const multiOrders = [
      {
        _id: "m-1",
        status: "shipped", // Aggregate order is still shipped because Farmer B hasn't delivered!
        paymentMethod: "UPI",
        paymentStatus: "completed",
        createdAt: todayIso,
        items: [
          {
            product: prodA._id.toString(),
            seller: farmerA._id.toString(),
            price: 100,
            quantity: 3, // 300 -> Farmer A ALREADY delivered & paid!
            fulfillmentStatus: "delivered",
          },
          {
            product: prodB._id.toString(),
            seller: farmerB._id.toString(),
            price: 200,
            quantity: 2, // 400 -> Farmer B still pending!
            fulfillmentStatus: "pending",
          },
        ],
      },
      {
        _id: "m-2",
        status: "processing",
        paymentMethod: "COD",
        paymentStatus: "pending",
        createdAt: todayIso,
        items: [
          {
            product: prodA._id.toString(),
            seller: farmerA._id.toString(),
            price: 50,
            quantity: 2, // 100 pending
            fulfillmentStatus: "processing",
          },
          {
            product: prodA._id.toString(),
            seller: farmerA._id.toString(),
            price: 999,
            quantity: 1, // Cancelled item must be ignored
            fulfillmentStatus: "cancelled",
          },
        ],
      },
    ];

    const metricsA = computeFarmerMetrics(multiOrders, farmerA._id.toString());
    assert.strictEqual(metricsA.settledRevenue, 300, "Farmer A's delivered+paid item must settle even while aggregate order is shipped");
    assert.strictEqual(metricsA.pendingRevenue, 100, "Farmer A's processing item is pending; cancelled item excluded");
    assert.strictEqual(metricsA.grossRevenue, 400);
    assert.strictEqual(metricsA.deliveredOrdersCount, 1);
    assert.strictEqual(metricsA.activeFulfillmentCount, 1);

    const metricsB = computeFarmerMetrics(multiOrders, farmerB._id.toString());
    assert.strictEqual(metricsB.settledRevenue, 0);
    assert.strictEqual(metricsB.pendingRevenue, 400);
    assert.strictEqual(metricsB.activeFulfillmentCount, 1);

    const trendA = computeWeeklyRevenueTrend(multiOrders, farmerA._id.toString());
    assert.strictEqual(trendA[6].revenue, 400, "7-day trend sums 300 + 100 (excluding cancelled item & Farmer B)");
  });

  // ============================================================================
  // STEP 4D-D1 REMEDIATION TESTS
  // ============================================================================

  test("11. restoreProductStockIdempotent refuses non-transactional / standalone execution without mutating stock", async () => {
    const prod = await Product.create({
      name: "TEST-4DD-Idempotent-Prod",
      category: "Vegetables",
      price: 30,
      stock: 10,
      unit: "kg",
      seller: farmerA._id,
      status: "available",
      isTest: true,
    });
    createdProductIds.push(prod._id);

    const key = `${new mongoose.Types.ObjectId()}:${new mongoose.Types.ObjectId()}`;

    await assert.rejects(
      async () => {
        await restoreProductStockIdempotent(prod._id, 5, key);
      },
      (err) => {
        assert.strictEqual(err.code, "TRANSACTION_REQUIRED");
        assert.strictEqual(err.statusCode, 503);
        return true;
      }
    );

    const dbProd = await Product.findById(prod._id).lean();
    assert.strictEqual(dbProd.stock, 10, "Stock must NOT mutate without an active replica-set transaction");
  });

  test("12. Standalone admin recovery fails closed (503) without mutating Order or Product, and /api/health reports topology status", async () => {
    const prod1 = await Product.create({
      name: "TEST-4DD-Crash1",
      category: "Vegetables",
      price: 40,
      stock: 16,
      unit: "kg",
      seller: farmerA._id,
      status: "available",
      isTest: true,
    });
    createdProductIds.push(prod1._id);

    const crashedOrder = await Order.create({
      buyer: consumerUser._id,
      status: "cancelled",
      stockRestorationStatus: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      subtotal: 160,
      totalAmount: 208,
      trackingId: `TF-4DD-CRASH-${Date.now()}`,
      items: [
        {
          product: prod1._id,
          seller: farmerA._id,
          name: prod1.name,
          quantity: 4,
          price: 40,
          fulfillmentStatus: "cancelled",
          stockRestorationState: "pending",
        },
      ],
    });
    createdOrderIds.push(crashedOrder._id);

    await assert.rejects(
      async () => recoverOrderStockRestoration(crashedOrder._id),
      (err) => err.code === "TRANSACTION_REQUIRED" && err.statusCode === 503
    );

    const recoverRes = await fetch(`${BASE_URL}/api/orders/${crashedOrder._id}/recover-restoration`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(recoverRes.status, 503);
    const recData = await recoverRes.json();
    assert.strictEqual(recData.code, "TRANSACTION_REQUIRED");

    const dbOrder = await Order.findById(crashedOrder._id).lean();
    assert.strictEqual(dbOrder.stockRestorationStatus, "pending");
    assert.strictEqual((await Product.findById(prod1._id)).stock, 16);

    const healthRes = await fetch(`${BASE_URL}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = await healthRes.json();
    assert.strictEqual(health.transactionsSupported, false);
    assert.strictEqual(health.stockRecovery.unsafeMutationsBlocked, true);
  });

  test("13. Legacy raw order missing fulfillmentStatus in shipped/delivered state rejects cancellation", async () => {
    const legacyShipped = await Order.collection.insertOne({
      buyer: consumerUser._id,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: prodA._id,
          name: prodA.name,
          quantity: 1,
          price: 45,
          unit: "kg",
        },
      ],
      subtotal: 45,
      totalAmount: 87.25,
      status: "shipped",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-LEGSHIP-${Date.now()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdOrderIds.push(legacyShipped.insertedId);

    const resBuyer = await fetch(`${BASE_URL}/api/orders/${legacyShipped.insertedId}/cancel`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(resBuyer.status, 400, "Legacy shipped order must reject cancellation");
  });

  test("14. Same farmer owning multiple items in different fulfillment states uses explicit itemId safely", async () => {
    const prodA2 = await Product.create({
      name: "TEST-4DD-Spinach-A2",
      category: "Vegetables",
      price: 25,
      stock: 30,
      unit: "bunch",
      seller: farmerA._id,
      status: "available",
      isTest: true,
    });
    createdProductIds.push(prodA2._id);

    const multiItemOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 2,
          price: 45,
          fulfillmentStatus: "processing",
        },
        {
          product: prodA2._id,
          seller: farmerA._id,
          name: prodA2.name,
          quantity: 3,
          price: 25,
          fulfillmentStatus: "pending",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 1,
          price: 80,
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 245,
      totalAmount: 297.25,
      status: "processing",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-MULTIITEM-${Date.now()}`,
    });
    createdOrderIds.push(multiItemOrder._id);

    const item1Id = multiItemOrder.items[0]._id.toString();
    const item2Id = multiItemOrder.items[1]._id.toString();
    const itemBId = multiItemOrder.items[2]._id.toString();

    // 14a: Omitting itemId when owned items are in mixed states returns clean 400 guiding itemId
    const resAmbiguous = await fetch(`${BASE_URL}/api/orders/${multiItemOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "shipped" }),
    });
    assert.strictEqual(resAmbiguous.status, 400);
    const ambData = await resAmbiguous.json();
    assert.match(ambData.message, /itemId/i);

    // 14b: Farmer A cannot update Farmer B's explicit itemId
    const resOtherItem = await fetch(`${BASE_URL}/api/orders/${multiItemOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing", itemId: itemBId }),
    });
    assert.strictEqual(resOtherItem.status, 403);

    // 14c: Farmer A advances ONLY item1Id (processing -> shipped); item2Id MUST stay 'pending'
    const resItem1 = await fetch(`${BASE_URL}/api/orders/${multiItemOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "shipped", itemId: item1Id }),
    });
    assert.strictEqual(resItem1.status, 200);
    const dItem1 = await resItem1.json();
    assert.strictEqual(dItem1.items.find((i) => i._id === item1Id).fulfillmentStatus, "shipped");
    assert.strictEqual(dItem1.items.find((i) => i._id === item2Id).fulfillmentStatus, "pending");
    assert.strictEqual(dItem1.status, "shipped", "Aggregate status becomes shipped");

    // 14d: Farmer A advances item2Id (pending -> processing) without affecting item1Id (shipped)
    const resItem2 = await fetch(`${BASE_URL}/api/orders/${multiItemOrder._id}/fulfillment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ fulfillmentStatus: "processing", itemId: item2Id }),
    });
    assert.strictEqual(resItem2.status, 200);
    const dItem2 = await resItem2.json();
    assert.strictEqual(dItem2.items.find((i) => i._id === item1Id).fulfillmentStatus, "shipped");
    assert.strictEqual(dItem2.items.find((i) => i._id === item2Id).fulfillmentStatus, "processing");
  });

  test("15. Aggregate synchronization retry exhaustion throws 409 conflict instead of silently returning stale HTTP 200", async () => {
    const staleOrderFixture = {
      _id: new mongoose.Types.ObjectId(),
      status: "pending",
      paymentStatus: "pending",
      updatedAt: new Date(),
      items: [{ fulfillmentStatus: "processing" }],
    };

    // Simulated mocked sync conflict where updateOrder always returns null (concurrently modified every attempt)
    await assert.rejects(
      async () => {
        await syncOrderAggregateStatus(staleOrderFixture._id, 3, {
          findOrder: async () => staleOrderFixture,
          updateOrder: async () => null,
        });
      },
      (err) => {
        assert.strictEqual(err.statusCode, 409);
        assert.match(err.message, /exhausted retries/i);
        return true;
      }
    );
  });

  test("16. Consumer and Admin order response contracts and frontend ownership alignment remain intact", async () => {
    const order = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: prodA._id,
          seller: farmerA._id,
          name: prodA.name,
          quantity: 2,
          price: 45,
          fulfillmentStatus: "pending",
        },
        {
          product: prodB._id,
          seller: farmerB._id,
          name: prodB.name,
          quantity: 1,
          price: 80,
          fulfillmentStatus: "pending",
        },
      ],
      subtotal: 170,
      tax: 8.5,
      deliveryFee: 40,
      platformFee: 4.25,
      totalAmount: 218.5,
      status: "pending",
      paymentMethod: "COD",
      paymentStatus: "pending",
      trackingId: `TF-4DD-CONTRACT-${Date.now()}`,
    });
    createdOrderIds.push(order._id);

    // Consumer GET /api/orders/my preserves all items and full financial breakdown
    const myRes = await fetch(`${BASE_URL}/api/orders/my`, {
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(myRes.status, 200);
    const myList = await myRes.json();
    const myOrd = myList.find((o) => o._id === order._id.toString());
    assert.ok(myOrd);
    assert.strictEqual(myOrd.items.length, 2);
    assert.strictEqual(myOrd.totalAmount, 218.5);
    assert.strictEqual(myOrd.tax, 8.5);
    assert.strictEqual(myOrd.deliveryFee, 40);

    // Admin GET /api/orders/:id preserves full multi-seller items and totals
    const admRes = await fetch(`${BASE_URL}/api/orders/${order._id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(admRes.status, 200);
    const admOrd = await admRes.json();
    assert.strictEqual(admOrd.items.length, 2);
    assert.strictEqual(admOrd.totalAmount, 218.5);

    // Frontend isItemOwnedByFarmer aligns with backend: explicit foreign item.seller returns false immediately
    const mismatchedItem = {
      seller: farmerB._id.toString(),
      product: { _id: prodA._id.toString(), seller: farmerA._id.toString() },
    };
    assert.strictEqual(
      isItemOwnedByFarmer(mismatchedItem, farmerA._id.toString(), [prodA._id.toString()]),
      false,
      "Explicit foreign item.seller must return false immediately without falling through"
    );

    // Legacy item without item.seller falls back to product.seller / farmerProductIds
    const legacyItem = {
      product: { _id: prodA._id.toString(), seller: farmerA._id.toString() },
    };
    assert.strictEqual(
      isItemOwnedByFarmer(legacyItem, farmerA._id.toString(), []),
      true,
      "Legacy item missing item.seller must still resolve via trusted product.seller"
    );
  });
});
