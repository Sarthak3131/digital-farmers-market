import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import { validateEnv } from "../config/validateEnv.js";
import { restoreProductStock, computeStatusFromStock } from "../controllers/orderController.js";
import { io as ioClient } from "../../frontent/node_modules/socket.io-client/build/esm/index.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";
const JWT_SECRET = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

describe("STEP 3: Production Lifecycle, Health & Security Fixes", () => {
  let adminUser;
  let consumerUser;
  let farmerUser;
  let adminToken;
  let consumerToken;
  let testProduct;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }

    adminUser = await User.findOne({ role: "admin" });
    consumerUser = await User.findOne({ role: "consumer" });
    farmerUser = await User.findOne({ role: "farmer" });

    assert.ok(adminUser, "Admin user must exist");
    assert.ok(consumerUser, "Consumer user must exist");
    assert.ok(farmerUser, "Farmer user must exist");

    adminToken = jwt.sign({ id: adminUser._id, role: adminUser.role }, JWT_SECRET, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: consumerUser._id, role: consumerUser.role }, JWT_SECRET, { expiresIn: "1h" });
  });

  after(async () => {
    if (testProduct) await Product.findByIdAndDelete(testProduct._id);
    await Product.deleteMany({ name: /^STEP-3/ });
    await User.deleteMany({ email: /step3_farmer_.*@test\.com/ });
    await mongoose.disconnect();
  });

  test("GET /health returns HTTP 200 with process liveness metadata", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.status, "ok");
    assert.ok(typeof data.uptime === "number");
    assert.ok(data.timestamp);
  });

  test("GET /api/health returns HTTP 200 with database readiness", async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.status, "healthy");
    assert.strictEqual(data.database, "connected");
    assert.ok(data.timestamp);
  });

  test("validateEnv() throws on missing or insecure secrets when NODE_ENV=production", () => {
    const originalEnv = { ...process.env };
    try {
      process.env.NODE_ENV = "production";
      process.env.MONGO_URI = "";
      assert.throws(() => validateEnv(), /MONGO_URI/i);

      process.env.MONGO_URI = "mongodb+srv://user:pass@cluster.mongodb.net/prod";
      process.env.JWT_SECRET = "short_insecure_key";
      assert.throws(() => validateEnv(), /JWT_SECRET must be at least 32 characters/i);

      process.env.JWT_SECRET = "your_jwt_secret_key_here_change_in_production";
      assert.throws(() => validateEnv(), /default placeholder/i);

      process.env.JWT_SECRET = "a_super_strong_production_secret_key_with_sufficient_entropy_123456789";
      process.env.CLIENT_URL = "*";
      assert.throws(() => validateEnv(), /Wildcard '\*' is prohibited/i);

      process.env.CLIENT_URL = "https://terrafresh.com";
      assert.strictEqual(validateEnv(), true, "Should pass when all production env vars are securely set");
    } finally {
      process.env = originalEnv;
    }
  });

  test("computeStatusFromStock correctly computes status thresholds", () => {
    assert.strictEqual(computeStatusFromStock(0), "sold_out");
    assert.strictEqual(computeStatusFromStock(-5), "sold_out");
    assert.strictEqual(computeStatusFromStock(5), "low_stock");
    assert.strictEqual(computeStatusFromStock(9), "low_stock");
    assert.strictEqual(computeStatusFromStock(10), "available");
    assert.strictEqual(computeStatusFromStock(100), "available");
  });

  test("restoreProductStock accurately sets status to low_stock when restored stock is < 10", async () => {
    testProduct = await Product.create({
      name: "STEP-3 Threshold Test Item",
      category: "Vegetables",
      price: 40,
      stock: 2,
      unit: "kg",
      seller: farmerUser._id,
      status: "sold_out",
      originState: "Punjab"
    });

    // Restore 5 units (total 7 units -> should be low_stock, NOT blindly available)
    const updated = await restoreProductStock(testProduct._id, 5);
    assert.strictEqual(updated.stock, 7);
    assert.strictEqual(updated.status, "low_stock", "Restored stock of 7 should be low_stock");

    // Restore another 10 units (total 17 units -> should be available)
    const updatedAvailable = await restoreProductStock(testProduct._id, 10);
    assert.strictEqual(updatedAvailable.stock, 17);
    assert.strictEqual(updatedAvailable.status, "available", "Restored stock >= 10 should be available");
  });

  test("Farmer registration notification is delivered to admin_room and NOT leaked to regular consumers", async () => {
    // Connect consumer socket
    const consumerSocket = ioClient(BASE_URL, {
      auth: { token: consumerToken },
      transports: ["websocket"],
      reconnection: false
    });

    // Connect admin socket
    const adminSocket = ioClient(BASE_URL, {
      auth: { token: adminToken },
      transports: ["websocket"],
      reconnection: false
    });

    await Promise.all([
      new Promise((res) => consumerSocket.on("connect", res)),
      new Promise((res) => adminSocket.on("connect", res))
    ]);

    let consumerReceivedNotification = false;
    consumerSocket.on("admin_notification", () => {
      consumerReceivedNotification = true;
    });

    const adminReceivedNotificationPromise = new Promise((resolve) => {
      adminSocket.on("admin_notification", (notif) => {
        resolve(notif);
      });
    });

    // Register a new farmer (with test bypass header to avoid collision with rate limiter test)
    const uniqueEmail = `step3_farmer_${Date.now()}@test.com`;
    const regRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-bypass-ratelimit": "test-bypass-secret"
      },
      body: JSON.stringify({
        name: "Ramesh Farmer",
        email: uniqueEmail,
        password: "password123",
        role: "farmer"
      })
    });

    assert.strictEqual(regRes.status, 201, "Farmer registration should succeed");

    // Admin must receive the notification
    const receivedNotif = await Promise.race([
      adminReceivedNotificationPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Admin notification timed out")), 4000))
    ]);

    assert.ok(receivedNotif, "Admin socket must receive admin_notification");
    assert.match(receivedNotif.message, /Ramesh Farmer.*registered/i);

    // Wait a brief tick to ensure consumer definitely did not receive it
    await new Promise((res) => setTimeout(res, 500));
    assert.strictEqual(
      consumerReceivedNotification,
      false,
      "Consumer socket MUST NOT receive private admin notification"
    );

    consumerSocket.disconnect();
    adminSocket.disconnect();
  });
});
