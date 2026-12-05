import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import Auction from "../models/Auction.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";

describe("PHASE 8C STEP 4D-C: Farmer Inventory CRUD & Integrity", () => {
  let farmerAToken;
  let farmerBToken;
  let consumerToken;
  let adminToken;
  let farmerA;
  let farmerB;
  let consumerUser;
  let adminUser;
  let productA1;
  let productA2;
  let productB1;
  let activeAuction;
  let activeOrder;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }

    const secret = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

    farmerA = await User.findOne({ email: "rajesh@farm.com" });
    farmerB = await User.findOne({ email: "suresh@farm.com" });
    consumerUser = await User.findOne({ role: "consumer" });
    adminUser = await User.findOne({ role: "admin" });

    assert.ok(farmerA, "Farmer A must exist");
    assert.ok(farmerB, "Farmer B must exist");
    assert.ok(consumerUser, "Consumer must exist");
    assert.ok(adminUser, "Admin must exist");

    farmerAToken = jwt.sign({ id: farmerA._id, role: farmerA.role }, secret, { expiresIn: "1h" });
    farmerBToken = jwt.sign({ id: farmerB._id, role: farmerB.role }, secret, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: consumerUser._id, role: consumerUser.role }, secret, { expiresIn: "1h" });
    adminToken = jwt.sign({ id: adminUser._id, role: adminUser.role }, secret, { expiresIn: "1h" });

    // Clean up any old test products for this suite
    await Product.deleteMany({ name: /^TEST-CRUD-/ });

    // Seed test products
    productA1 = await Product.create({
      name: "TEST-CRUD-Alphonso Mangoes",
      category: "Fruits",
      price: 180,
      stock: 40,
      unit: "dozen",
      seller: farmerA._id,
      status: "available",
      isTest: true
    });

    productA2 = await Product.create({
      name: "TEST-CRUD-Auction Produce",
      category: "Vegetables",
      price: 60,
      stock: 100,
      unit: "kg",
      seller: farmerA._id,
      status: "available",
      isTest: true
    });

    productB1 = await Product.create({
      name: "TEST-CRUD-Wheat Harvest",
      category: "Grains",
      price: 45,
      stock: 200,
      unit: "kg",
      seller: farmerB._id,
      status: "available",
      isTest: true
    });

    // Create an active auction referencing productA2
    const oneDayAhead = new Date(Date.now() + 24 * 3600 * 1000);
    activeAuction = await Auction.create({
      product: productA2._id,
      seller: farmerA._id,
      startingPrice: 60,
      currentPrice: 60,
      endTime: oneDayAhead,
      status: "active"
    });
  });

  after(async () => {
    if (activeAuction) await Auction.findByIdAndDelete(activeAuction._id);
    if (activeOrder) await Order.findByIdAndDelete(activeOrder._id);
    await Product.deleteMany({ name: /^TEST-CRUD-/ });
    await mongoose.disconnect();
  });

  test("1. GET /api/products/my returns ONLY the authenticated farmer's products", async () => {
    const res = await fetch(`${BASE_URL}/api/products/my`, {
      headers: { Authorization: `Bearer ${farmerAToken}` }
    });
    assert.strictEqual(res.status, 200);
    const myProducts = await res.json();
    assert.ok(Array.isArray(myProducts));

    // Must include productA1 and productA2, but NOT productB1
    const ids = myProducts.map((p) => p._id.toString());
    assert.ok(ids.includes(productA1._id.toString()), "Must include Farmer A product");
    assert.ok(!ids.includes(productB1._id.toString()), "Must NOT include Farmer B product");

    // Every returned product must belong to Farmer A
    assert.ok(
      myProducts.every((p) => (p.seller?._id || p.seller).toString() === farmerA._id.toString()),
      "Every item in getMyProducts must belong to authenticated farmer"
    );
  });

  test("2. POST /api/products creates product with server-derived seller ID", async () => {
    const fakeSellerId = new mongoose.Types.ObjectId().toString();
    const res = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${farmerAToken}`
      },
      body: JSON.stringify({
        name: "TEST-CRUD-Fresh Baby Spinach",
        category: "Vegetables",
        price: 35,
        stock: 25,
        unit: "bunch",
        grade: "A+",
        description: "Organically grown tender baby spinach.",
        seller: fakeSellerId // Tampered seller in body
      })
    });

    assert.strictEqual(res.status, 201);
    const created = await res.json();
    assert.strictEqual(created.name, "TEST-CRUD-Fresh Baby Spinach");
    assert.strictEqual(created.price, 35);
    assert.strictEqual(created.stock, 25);
    assert.strictEqual(created.status, "available");
    // Seller MUST match authenticated user, ignoring client-provided seller
    assert.strictEqual(
      (created.seller?._id || created.seller).toString(),
      farmerA._id.toString(),
      "Server identity must override body seller"
    );

    // Cleanup created test product
    await Product.findByIdAndDelete(created._id);
  });

  test("3. POST /api/products rejects invalid price (zero, negative, non-numeric)", async () => {
    // Zero price
    const resZero = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ name: "TEST-CRUD-Bad Price", price: 0, stock: 10 })
    });
    assert.strictEqual(resZero.status, 400);

    // Negative price
    const resNeg = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ name: "TEST-CRUD-Bad Price", price: -50, stock: 10 })
    });
    assert.strictEqual(resNeg.status, 400);

    // Missing price
    const resMissing = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ name: "TEST-CRUD-Bad Price", stock: 10 })
    });
    assert.strictEqual(resMissing.status, 400);
  });

  test("4. POST /api/products rejects negative stock", async () => {
    const resNegStock = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ name: "TEST-CRUD-Bad Stock", price: 40, stock: -15 })
    });
    assert.strictEqual(resNegStock.status, 400);
    const body = await resNegStock.json();
    assert.ok(body.message.includes("Stock cannot be negative"));
  });

  test("5. PUT /api/products/:id updates product and recomputes stock status", async () => {
    // Update to low stock (stock = 5 -> low_stock)
    const resLow = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ stock: 5, price: 195 })
    });
    assert.strictEqual(resLow.status, 200);
    const updatedLow = await resLow.json();
    assert.strictEqual(updatedLow.stock, 5);
    assert.strictEqual(updatedLow.price, 195);
    assert.strictEqual(updatedLow.status, "low_stock");

    // Update to 0 stock -> sold_out
    const resZero = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ stock: 0 })
    });
    assert.strictEqual(resZero.status, 200);
    const updatedZero = await resZero.json();
    assert.strictEqual(updatedZero.stock, 0);
    assert.strictEqual(updatedZero.status, "sold_out");

    // Restore stock to 50 -> available
    await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerAToken}` },
      body: JSON.stringify({ stock: 50 })
    });
  });

  test("6. PUT /api/products/:id rejects unauthorized cross-farmer update (HTTP 403)", async () => {
    // Farmer B attempts to update Farmer A's product
    const res = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerBToken}` },
      body: JSON.stringify({ price: 10 })
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(data.message.includes("Not authorized"));
  });

  test("7. DELETE /api/products/:id rejects unauthorized cross-farmer delete (HTTP 403)", async () => {
    // Farmer B attempts to delete Farmer A's product
    const res = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerBToken}` }
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(data.message.includes("Not authorized"));
  });

  test("8. DELETE /api/products/:id rejects deleting product with active auction (HTTP 400)", async () => {
    // productA2 is currently referenced by activeAuction
    const res = await fetch(`${BASE_URL}/api/products/${productA2._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerAToken}` }
    });

    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.ok(data.message.includes("active auction lot"));
  });

  test("9. DELETE /api/products/:id rejects deleting product in active order (HTTP 400)", async () => {
    // Create an active fulfillment order referencing productA1
    activeOrder = await Order.create({
      buyer: consumerUser._id,
      items: [
        {
          product: productA1._id,
          seller: farmerA._id,
          name: productA1.name,
          quantity: 2,
          price: productA1.price,
          unit: productA1.unit
        }
      ],
      subtotal: productA1.price * 2,
      totalAmount: productA1.price * 2 + 40,
      status: "processing", // Active fulfillment
      paymentStatus: "completed",
      trackingId: `TEST-ORD-${Date.now()}`
    });

    const res = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerAToken}` }
    });

    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.ok(data.message.includes("active orders awaiting fulfillment"));
  });

  test("10. DELETE /api/products/:id succeeds when no active constraints exist", async () => {
    // Create an unencumbered product
    const tempProd = await Product.create({
      name: "TEST-CRUD-Disposable Product",
      category: "Other",
      price: 50,
      stock: 10,
      seller: farmerA._id,
      status: "available",
      isTest: true
    });

    const res = await fetch(`${BASE_URL}/api/products/${tempProd._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${farmerAToken}` }
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.id, tempProd._id.toString());

    // Verify removed from database
    const checkDb = await Product.findById(tempProd._id);
    assert.strictEqual(checkDb, null);
  });

  test("11. Consumer role is rejected from product mutation APIs (HTTP 403)", async () => {
    // POST
    const postRes = await fetch(`${BASE_URL}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({ name: "Consumer Produce", price: 50 })
    });
    assert.strictEqual(postRes.status, 403);

    // PUT
    const putRes = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({ price: 50 })
    });
    assert.strictEqual(putRes.status, 403);

    // DELETE
    const delRes = await fetch(`${BASE_URL}/api/products/${productA1._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${consumerToken}` }
    });
    assert.strictEqual(delRes.status, 403);
  });
});
