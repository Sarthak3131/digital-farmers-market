import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Auction from "../models/Auction.js";
import Bid from "../models/Bid.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";

describe("SEC-10: Public Auction API Seller Privacy Enforcement", () => {
  let farmerUser;
  let buyerUser;
  let farmerToken;
  let buyerToken;
  let testProduct;
  let testAuction;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }

    const secret = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

    farmerUser = await User.findOne({ role: "farmer" });
    buyerUser = await User.findOne({ role: "consumer" });

    assert.ok(farmerUser, "Farmer user must exist in DB");
    assert.ok(buyerUser, "Consumer user must exist in DB");

    farmerToken = jwt.sign({ id: farmerUser._id, role: farmerUser.role }, secret, { expiresIn: "1h" });
    buyerToken = jwt.sign({ id: buyerUser._id, role: buyerUser.role }, secret, { expiresIn: "1h" });

    // Create a dedicated test product for auction testing
    testProduct = await Product.create({
      name: "TEST-SEC10 Auction Product",
      category: "Fruits",
      price: 150,
      stock: 30,
      unit: "kg",
      seller: farmerUser._id,
      status: "available",
      originState: "Maharashtra",
      isTest: true,
    });
  });

  after(async () => {
    if (testAuction) {
      await Bid.deleteMany({ auction: testAuction._id });
      await Auction.findByIdAndDelete(testAuction._id);
    }
    if (testProduct) {
      await Product.findByIdAndDelete(testProduct._id);
    }
    await Product.deleteMany({ name: /^TEST-SEC10/ });
    await Auction.deleteMany({ product: testProduct?._id });
    await mongoose.disconnect();
  });

  test("1. Authenticated farmer can create auction without leaking phone/email in serialized response", async () => {
    const futureTime = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const res = await fetch(`${BASE_URL}/api/auctions/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${farmerToken}`,
      },
      body: JSON.stringify({
        productId: testProduct._id.toString(),
        startingPrice: 100,
        bidIncrement: 20,
        endTime: futureTime,
      }),
    });

    assert.strictEqual(res.status, 201, "Auction creation should return 201 Created");
    testAuction = await res.json();

    assert.ok(testAuction._id, "Auction must have an _id");
    assert.ok(testAuction.seller, "Auction must have seller populated");
    assert.strictEqual(testAuction.seller.name, farmerUser.name, "Seller name must match");
    assert.notStrictEqual(testAuction.seller.isVerified, undefined, "isVerified must be present");

    // Strict Privacy Verifications:
    assert.strictEqual(
      testAuction.seller.phone,
      undefined,
      "Serialized creation response must NOT contain seller phone"
    );
    assert.strictEqual(
      testAuction.seller.email,
      undefined,
      "Serialized creation response must NOT contain seller email"
    );
  });

  test("2. Public GET /api/auctions does NOT expose seller email or phone for any auction", async () => {
    const res = await fetch(`${BASE_URL}/api/auctions`);
    assert.strictEqual(res.status, 200, "GET /api/auctions should return 200");
    const auctions = await res.json();

    assert.ok(Array.isArray(auctions), "Response must be an array of auctions");
    assert.ok(auctions.length > 0, "There should be at least one active auction");

    for (const a of auctions) {
      if (a.seller && typeof a.seller === "object") {
        assert.strictEqual(
          a.seller.phone,
          undefined,
          `Public auction ${a._id} must NOT expose seller phone`
        );
        assert.strictEqual(
          a.seller.email,
          undefined,
          `Public auction ${a._id} must NOT expose seller email`
        );
        assert.ok(a.seller.name, `Public auction ${a._id} seller must retain name`);
      }
      if (a.highestBidder && typeof a.highestBidder === "object") {
        assert.strictEqual(
          a.highestBidder.email,
          undefined,
          `Public auction ${a._id} must NOT expose highestBidder email`
        );
      }
    }
  });

  test("3. Public GET /api/auctions/:id does NOT expose seller email or phone", async () => {
    assert.ok(testAuction?._id, "Test auction must exist");

    const res = await fetch(`${BASE_URL}/api/auctions/${testAuction._id}`);
    assert.strictEqual(res.status, 200, "GET /api/auctions/:id should return 200");
    const auction = await res.json();

    assert.strictEqual(auction._id, testAuction._id);
    assert.ok(auction.seller, "Auction details must include seller");
    assert.strictEqual(auction.seller.name, farmerUser.name, "Seller name must be visible");
    assert.notStrictEqual(auction.seller.isVerified, undefined, "isVerified must be visible");

    // Strict Privacy Verifications:
    assert.strictEqual(auction.seller.phone, undefined, "Public auction details must NOT expose seller phone");
    assert.strictEqual(auction.seller.email, undefined, "Public auction details must NOT expose seller email");
  });

  test("4. Authenticated consumer can place bid without breaking auction workflow", async () => {
    assert.ok(testAuction?._id, "Test auction must exist");

    const res = await fetch(`${BASE_URL}/api/auctions/bid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        auctionId: testAuction._id,
        amount: 120, // startingPrice 100 + bidIncrement 20
      }),
    });

    assert.strictEqual(res.status, 200, "Bid placement should return 200 OK");
    const bidResult = await res.json();

    assert.strictEqual(bidResult.currentPrice, 120);
    assert.strictEqual(bidResult.highestBidder.name, buyerUser.name);

    // Verify auction details now reflect leading bid with bidder name but no bidder email
    const detailRes = await fetch(`${BASE_URL}/api/auctions/${testAuction._id}`);
    const updatedAuction = await detailRes.json();

    assert.strictEqual(updatedAuction.currentPrice, 120);
    assert.ok(updatedAuction.highestBidder, "highestBidder must be populated");
    assert.strictEqual(updatedAuction.highestBidder.name, buyerUser.name);
    assert.strictEqual(
      updatedAuction.highestBidder.email,
      undefined,
      "Public auction details must NOT expose highestBidder email"
    );
  });
});
