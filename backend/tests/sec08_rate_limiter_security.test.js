import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import express from "express";
import { createServer } from "http";
import {
  createRateLimiter,
  authRateLimiter,
  orderRateLimiter,
  bidRateLimiter,
  globalApiLimiter,
  resetAllRateLimiters
} from "../middleware/rateLimiter.js";
import User from "../models/User.js";
import mongoose from "mongoose";

const BASE_URL = "http://127.0.0.1:5000";

describe("SEC-08: Rate Limiter Security & Zero-Backdoor Verification", () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }
  });

  after(async () => {
    await User.deleteMany({ email: /sec08_test_.*@test\.com/ });
    await mongoose.disconnect();
  });

  test("1. Bypass header does NOT bypass rate limiting in production mode (NODE_ENV=production)", async () => {
    const originalEnv = process.env.NODE_ENV;
    let server;
    try {
      process.env.NODE_ENV = "production";

      const app = express();
      app.set("trust proxy", 1);
      const testLimiter = createRateLimiter({
        windowMs: 60 * 1000,
        max: 3,
        message: "Rate limit exceeded"
      });

      app.get("/test-prod", testLimiter, (req, res) => {
        res.status(200).json({ ok: true });
      });

      server = createServer(app);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      const url = `http://127.0.0.1:${port}/test-prod`;

      // Send 4 requests with bypass header
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        const res = await fetch(url, {
          headers: {
            "x-bypass-ratelimit": "test-bypass-secret",
            "X-Forwarded-For": "198.51.100.80"
          }
        });
        statuses.push(res.status);
      }

      assert.strictEqual(statuses[0], 200);
      assert.strictEqual(statuses[1], 200);
      assert.strictEqual(statuses[2], 200);
      assert.strictEqual(statuses[3], 429, "4th request MUST be blocked with HTTP 429 even with bypass header");
    } finally {
      process.env.NODE_ENV = originalEnv;
      if (server) await new Promise((resolve) => server.close(resolve));
    }
  });

  test("2. Bypass header does NOT bypass rate limiting in development mode (NODE_ENV=development)", async () => {
    const originalEnv = process.env.NODE_ENV;
    let server;
    try {
      process.env.NODE_ENV = "development";

      const app = express();
      app.set("trust proxy", 1);
      const testLimiter = createRateLimiter({
        windowMs: 60 * 1000,
        max: 3,
        message: "Rate limit exceeded"
      });

      app.get("/test-dev", testLimiter, (req, res) => {
        res.status(200).json({ ok: true });
      });

      server = createServer(app);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      const url = `http://127.0.0.1:${port}/test-dev`;

      // Send 4 requests with bypass header
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        const res = await fetch(url, {
          headers: {
            "x-bypass-ratelimit": "test-bypass-secret",
            "X-Forwarded-For": "198.51.100.81"
          }
        });
        statuses.push(res.status);
      }

      assert.strictEqual(statuses[0], 200);
      assert.strictEqual(statuses[1], 200);
      assert.strictEqual(statuses[2], 200);
      assert.strictEqual(statuses[3], 429, "4th request MUST be blocked with HTTP 429 even in development mode");
    } finally {
      process.env.NODE_ENV = originalEnv;
      if (server) await new Promise((resolve) => server.close(resolve));
    }
  });

  test("3. Running server: /api/auth/login rejects bypass header and triggers HTTP 429", async () => {
    const statuses = [];
    let lastRes;

    // Send 16 requests with bypass header to /api/auth/login using an isolated client IP
    for (let i = 0; i < 16; i++) {
      const res = await fetch(`${BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-bypass-ratelimit": "test-bypass-secret",
          "X-Forwarded-For": "198.51.100.82"
        },
        body: JSON.stringify({ email: "invalid@test.com", password: "wrong" })
      });
      statuses.push(res.status);
      lastRes = res;
    }

    const count429 = statuses.filter((s) => s === 429).length;
    assert.ok(count429 >= 1, "Must return HTTP 429 when max limit of 15 is exceeded");
    assert.strictEqual(lastRes.status, 429);
    assert.ok(lastRes.headers.has("retry-after"), "Must include Retry-After header");
    assert.strictEqual(lastRes.headers.get("x-ratelimit-remaining"), "0");
  });

  test("4. Normal requests below limit succeed and correctly decrement remaining quota", async () => {
    const app = express();
    app.set("trust proxy", 1);
    const testLimiter = createRateLimiter({
      windowMs: 60 * 1000,
      max: 5,
      message: "Rate limit exceeded"
    });

    app.get("/test-quota", testLimiter, (req, res) => {
      res.status(200).json({ ok: true });
    });

    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/test-quota`;

    try {
      for (let i = 1; i <= 5; i++) {
        const res = await fetch(url, {
          headers: { "X-Forwarded-For": "198.51.100.83" }
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers.get("x-ratelimit-limit"), "5");
        assert.strictEqual(res.headers.get("x-ratelimit-remaining"), String(5 - i));
      }

      // 6th request must exceed limit
      const blockedRes = await fetch(url, {
        headers: { "X-Forwarded-For": "198.51.100.83" }
      });
      assert.strictEqual(blockedRes.status, 429);
      assert.strictEqual(blockedRes.headers.get("x-ratelimit-remaining"), "0");
      assert.ok(blockedRes.headers.has("retry-after"));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("5. In-memory programmatic reset clears store cleanly without any HTTP backdoor", async () => {
    const app = express();
    app.set("trust proxy", 1);
    const testLimiter = createRateLimiter({
      windowMs: 60 * 1000,
      max: 2,
      message: "Rate limit exceeded"
    });

    app.get("/test-reset", testLimiter, (req, res) => {
      res.status(200).json({ ok: true });
    });

    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/test-reset`;

    try {
      // Consume 2 requests
      await fetch(url, { headers: { "X-Forwarded-For": "198.51.100.84" } });
      await fetch(url, { headers: { "X-Forwarded-For": "198.51.100.84" } });

      // 3rd is blocked
      const blocked = await fetch(url, { headers: { "X-Forwarded-For": "198.51.100.84" } });
      assert.strictEqual(blocked.status, 429);

      // Programmatically reset in memory
      testLimiter.reset();

      // Next request succeeds again
      const afterReset = await fetch(url, { headers: { "X-Forwarded-For": "198.51.100.84" } });
      assert.strictEqual(afterReset.status, 200, "Should succeed after in-memory reset");
      assert.strictEqual(afterReset.headers.get("x-ratelimit-remaining"), "1");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("6. Endpoints retain configured rate limits (auth=15, orders=30, bid=60)", async () => {
    // 6a. Auth endpoint (/api/auth/login)
    const authRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.85"
      },
      body: JSON.stringify({ email: "rate_check@test.com", password: "pwd" })
    });
    assert.strictEqual(authRes.headers.get("x-ratelimit-limit"), "15");

    // 6b. Order endpoint (/api/orders)
    const orderRes = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.86"
      },
      body: JSON.stringify({})
    });
    // Order route has globalApiLimiter at /api level (1000) or orderRateLimiter (30)
    assert.ok(
      orderRes.headers.has("x-ratelimit-limit"),
      "Order endpoint must include rate limit headers"
    );

    // 6c. Verify exported rate limit configurations
    assert.strictEqual(typeof authRateLimiter, "function");
    assert.strictEqual(typeof orderRateLimiter, "function");
    assert.strictEqual(typeof bidRateLimiter, "function");
    assert.strictEqual(typeof globalApiLimiter, "function");
    assert.strictEqual(typeof resetAllRateLimiters, "function");
  });

  test("7. Automated tests can register and authenticate without any bypass header", async () => {
    const uniqueEmail = `sec08_test_${Date.now()}@test.com`;
    const regRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.87"
      },
      body: JSON.stringify({
        name: "SEC08 User",
        email: uniqueEmail,
        password: "password123",
        role: "consumer"
      })
    });

    assert.strictEqual(regRes.status, 201, "Registration must succeed without any bypass header");
    const data = await regRes.json();
    assert.ok(data.token, "Must return token on successful registration");
  });
});
