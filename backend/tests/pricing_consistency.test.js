import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import { calculateOrderFinancials } from "../controllers/orderController.js";
import { calculatePricing } from "../../frontent/src/utils/pricing.js";
import { startIsolatedReplicaSetApp } from "./helpers/rsTestServer.js";

dotenv.config();

let BASE_URL = "http://127.0.0.1:5000";
const JWT_SECRET = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

describe("PHASE 8C STEP 1: Unified Pricing Engine & Contract Verification", () => {
  let rsHarness = null;
  let consumerUser;
  let farmerUser;
  let consumerToken;
  let cheapProduct; // ₹30 product
  let expensiveProduct; // ₹500 product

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
      rsHarness = await startIsolatedReplicaSetApp({ dbName: "terrafresh_pricing_rs" });
      BASE_URL = rsHarness.baseUrl;
    } else if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }

    consumerUser =
      (await User.findOne({ role: "consumer" })) ||
      (await User.create({ name: "Pricing Consumer", email: "pricing_c@test.com", password: "Password123!", role: "consumer" }));
    farmerUser =
      (await User.findOne({ role: "farmer" })) ||
      (await User.create({ name: "Pricing Farmer", email: "pricing_f@test.com", password: "Password123!", role: "farmer" }));

    assert.ok(consumerUser, "Consumer user required");
    assert.ok(farmerUser, "Farmer user required");

    consumerToken = jwt.sign(
      { id: consumerUser._id, role: consumerUser.role },
      JWT_SECRET,
      { expiresIn: "1h" }
    );

    // Create test products for pricing verification
    cheapProduct = await Product.create({
      name: "TEST-Pricing Cheap Produce",
      category: "Vegetables",
      price: 30,
      stock: 50,
      unit: "kg",
      seller: farmerUser._id,
      isTest: true
    });

    expensiveProduct = await Product.create({
      name: "TEST-Pricing Premium Produce",
      category: "Organic",
      price: 500,
      stock: 50,
      unit: "kg",
      seller: farmerUser._id,
      isTest: true
    });
  });

  after(async () => {
    await Product.deleteMany({ isTest: true });
    await Order.deleteMany({ "items.name": /^TEST-Pricing/ });
    if (rsHarness) {
      await rsHarness.stop();
    } else {
      await mongoose.disconnect();
    }
  });

  // --------------------------------------------------------------------------
  // 1. Required Subtotal Boundary Tests: ₹30, ₹300, ₹499, ₹500, ₹600
  // --------------------------------------------------------------------------
  test("1. Required subtotal boundaries produce exact expected fees and totals", () => {
    const cases = [
      { subtotal: 30, expectedDelivery: 40, expectedTax: 1.5, expectedTotal: 71.5 },
      { subtotal: 300, expectedDelivery: 40, expectedTax: 15.0, expectedTotal: 355.0 },
      { subtotal: 499, expectedDelivery: 40, expectedTax: 24.95, expectedTotal: 563.95 },
      { subtotal: 500, expectedDelivery: 0, expectedTax: 25.0, expectedTotal: 525.0 },
      { subtotal: 600, expectedDelivery: 0, expectedTax: 30.0, expectedTotal: 630.0 }
    ];

    for (const c of cases) {
      // Test Backend Calculation
      const be = calculateOrderFinancials(c.subtotal);
      assert.strictEqual(be.deliveryFee, c.expectedDelivery, `BE Delivery fee for ₹${c.subtotal}`);
      assert.strictEqual(be.tax, c.expectedTax, `BE Tax for ₹${c.subtotal}`);
      assert.strictEqual(be.totalAmount, c.expectedTotal, `BE Total for ₹${c.subtotal}`);

      // Test Frontend Calculation
      const fe = calculatePricing(c.subtotal);
      assert.strictEqual(fe.deliveryFee, c.expectedDelivery, `FE Delivery fee for ₹${c.subtotal}`);
      assert.strictEqual(fe.tax, c.expectedTax, `FE Tax for ₹${c.subtotal}`);
      assert.strictEqual(fe.total, c.expectedTotal, `FE Total for ₹${c.subtotal}`);
      assert.strictEqual(fe.isFreeDelivery, c.subtotal >= 500);

      // Verify BE and FE are 100% synchronized
      assert.strictEqual(be.deliveryFee, fe.deliveryFee, `Parity on delivery fee for ₹${c.subtotal}`);
      assert.strictEqual(be.tax, fe.tax, `Parity on tax for ₹${c.subtotal}`);
      assert.strictEqual(be.totalAmount, fe.total, `Parity on total for ₹${c.subtotal}`);
    }
  });

  // --------------------------------------------------------------------------
  // 2. Strict Threshold Edge Cases & Floating Point Decimal Precision
  // --------------------------------------------------------------------------
  test("2. Delivery fee threshold boundary at ₹499.99 vs ₹500.00", () => {
    const under = calculatePricing(499.99);
    assert.strictEqual(under.deliveryFee, 40, "₹499.99 must incur ₹40 delivery fee");
    assert.strictEqual(under.isFreeDelivery, false);
    assert.strictEqual(under.amountNeededForFreeDelivery, 0.01);

    const exact = calculatePricing(500.0);
    assert.strictEqual(exact.deliveryFee, 0, "₹500.00 must qualify for FREE delivery");
    assert.strictEqual(exact.isFreeDelivery, true);
    assert.strictEqual(exact.amountNeededForFreeDelivery, 0);

    const over = calculatePricing(500.01);
    assert.strictEqual(over.deliveryFee, 0, "₹500.01 must qualify for FREE delivery");
    assert.strictEqual(over.isFreeDelivery, true);
  });

  test("3. Empty cart and zero/negative subtotal handling", () => {
    const zero = calculatePricing(0);
    assert.strictEqual(zero.subtotal, 0);
    assert.strictEqual(zero.tax, 0);
    assert.strictEqual(zero.deliveryFee, 0);
    assert.strictEqual(zero.total, 0);

    const negative = calculatePricing(-50);
    assert.strictEqual(negative.subtotal, 0);
    assert.strictEqual(negative.total, 0);
  });

  // --------------------------------------------------------------------------
  // 4. End-to-End Regression Test for the Original Screen Recording Example:
  // Subtotal ₹30 -> Tax ₹1.50 -> Delivery ₹40 -> Final Total ₹71.50
  // --------------------------------------------------------------------------
  test("4. E2E Order Creation: Subtotal ₹30 produces exactly ₹71.50 total", async () => {
    const orderPayload = {
      items: [
        {
          product: cheapProduct._id.toString(),
          name: cheapProduct.name,
          quantity: 1,
          price: 30
        }
      ],
      shippingAddress: {
        name: "Test Consumer",
        phone: "9876543210",
        address: "123 Green Farm Lane",
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "400001"
      },
      paymentMethod: "cod",
      deliverySlot: "Deliver Now"
    };

    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${consumerToken}`
      },
      body: JSON.stringify(orderPayload)
    });

    assert.strictEqual(res.status, 201, "Order creation should return HTTP 201");
    const order = await res.json();

    assert.strictEqual(order.subtotal, 30, "Subtotal must be ₹30");
    assert.strictEqual(order.tax, 1.5, "GST Tax must be ₹1.50 (5%)");
    assert.strictEqual(order.deliveryFee, 40, "Delivery fee must be ₹40");
    assert.strictEqual(order.totalAmount, 71.5, "Total amount must be exactly ₹71.50");
  });

  // --------------------------------------------------------------------------
  // 5. Quantity Changes & Free Delivery Order (Subtotal >= ₹500)
  // --------------------------------------------------------------------------
  test("5. Quantity update and high-value order (₹500) achieves FREE delivery", async () => {
    const orderPayload = {
      items: [
        {
          product: expensiveProduct._id.toString(),
          name: expensiveProduct.name,
          quantity: 1,
          price: 500
        }
      ],
      shippingAddress: {
        name: "Test Consumer",
        phone: "9876543210",
        address: "123 Green Farm Lane",
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "400001"
      },
      paymentMethod: "cod"
    };

    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${consumerToken}`
      },
      body: JSON.stringify(orderPayload)
    });

    assert.strictEqual(res.status, 201);
    const order = await res.json();

    assert.strictEqual(order.subtotal, 500);
    assert.strictEqual(order.tax, 25.0, "5% tax on ₹500 is ₹25.00");
    assert.strictEqual(order.deliveryFee, 0, "Delivery fee must be ₹0 (FREE)");
    assert.strictEqual(order.totalAmount, 525.0, "Total amount must be ₹525.00 (500 + 25 + 0)");
  });

  // --------------------------------------------------------------------------
  // 6. Security Defense: Client Tampering with Price/Total is Rejected
  // --------------------------------------------------------------------------
  test("6. Server recalculates prices authoritatively, ignoring client tampering", async () => {
    const maliciousPayload = {
      items: [
        {
          product: cheapProduct._id.toString(),
          name: cheapProduct.name,
          quantity: 1,
          price: 1.0, // Attacker claims price is ₹1 instead of real ₹30
          tax: 0,
          deliveryFee: 0,
          totalAmount: 1.0 // Attacker claims total is ₹1
        }
      ],
      shippingAddress: {
        name: "Attacker",
        phone: "9999999999",
        address: "Fake St",
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "400001"
      },
      paymentMethod: "cod",
      totalAmount: 1.0 // Tampered payload root total
    };

    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${consumerToken}`
      },
      body: JSON.stringify(maliciousPayload)
    });

    assert.strictEqual(res.status, 201);
    const order = await res.json();

    // Server must use the trusted database price (₹30), completely ignoring client-supplied ₹1.00
    assert.strictEqual(order.items[0].price, 30, "Server must enforce real DB price of ₹30");
    assert.strictEqual(order.subtotal, 30, "Server must enforce subtotal ₹30");
    assert.strictEqual(order.tax, 1.5);
    assert.strictEqual(order.deliveryFee, 40);
    assert.strictEqual(order.totalAmount, 71.5, "Server must enforce authoritative total of ₹71.50");
  });

  // --------------------------------------------------------------------------
  // 7. Empty Cart Defense: Server Rejects Empty Order
  // --------------------------------------------------------------------------
  test("7. Server rejects empty cart submission with HTTP 400", async () => {
    const emptyPayload = {
      items: [],
      shippingAddress: {
        name: "Test",
        phone: "9876543210",
        address: "Address",
        city: "City",
        state: "State",
        pincode: "400001"
      }
    };

    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${consumerToken}`
      },
      body: JSON.stringify(emptyPayload)
    });

    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.match(data.message, /cart cannot be empty/i);
  });
});
