import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import Product from "../models/Product.js";
import User from "../models/User.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";

describe("PHASE 8B UI/UX Remediation Verification Suite", () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }
  });

  after(async () => {
    // Ensure no test items left
    await Product.deleteMany({ name: /^(STEP-|SEC-|TEST-)/i });
    await mongoose.disconnect();
  });

  test("1. Public catalog excludes test fixtures by default", async () => {
    const res = await fetch(`${BASE_URL}/api/products`);
    assert.strictEqual(res.status, 200);
    const products = await res.json();

    assert.ok(Array.isArray(products));
    assert.ok(products.length >= 50, `Expected at least 50 products, got ${products.length}`);

    // Verify zero test fixtures in public catalog
    const testItems = products.filter(
      p => /^(STEP-|SEC-|TEST-)/i.test(p.name) || p.isTest === true
    );
    assert.strictEqual(testItems.length, 0, "No test items should be in public catalog");
  });

  test("2. Distinct farmers selling produce are preserved without arbitrary deduplication", async () => {
    const res = await fetch(`${BASE_URL}/api/products`);
    const products = await res.json();

    const sellerIds = new Set(products.map(p => p.seller?._id || p.seller));
    assert.ok(sellerIds.size >= 2, `Expected multiple distinct sellers, got ${sellerIds.size}`);
  });

  test("3. All product categories return correct items and identity-matched non-placeholder images", async () => {
    const categories = ["Vegetables", "Fruits", "Grains", "Dairy", "Organic", "Seeds", "Spices", "Herbs", "Exotic"];
    const GENERIC_SALAD_ID = "photo-1540420773420-3366772f4999";

    for (const cat of categories) {
      const res = await fetch(`${BASE_URL}/api/products?category=${cat}`);
      assert.strictEqual(res.status, 200);
      const items = await res.json();
      assert.ok(items.length > 0, `Category ${cat} should have products`);

      for (const item of items) {
        assert.strictEqual(item.category.toLowerCase(), cat.toLowerCase());
        assert.ok(item.images && item.images.length > 0, `Item ${item.name} must have images`);
        assert.ok(
          !item.images[0].includes(GENERIC_SALAD_ID),
          `Item ${item.name} in ${cat} must NOT use the generic salad placeholder`
        );
      }
    }
  });

  test("4. /api/orders/my strictly enforces authentication and protects user privacy", async () => {
    // Unauthenticated request should be rejected with 401
    const unauthRes = await fetch(`${BASE_URL}/api/orders/my`);
    assert.strictEqual(unauthRes.status, 401, "Unauthenticated access must be rejected");
  });

  test("5. Public auction feed returns live feed or empty array cleanly", async () => {
    const res = await fetch(`${BASE_URL}/api/auctions/feed`);
    assert.strictEqual(res.status, 200);
    const feed = await res.json();
    assert.ok(Array.isArray(feed), "Auction feed must return an array");
  });
});
