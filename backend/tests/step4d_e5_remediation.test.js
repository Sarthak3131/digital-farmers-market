import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import express from "express";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";
import KycCleanupTask from "../models/KycCleanupTask.js";
import adminRoutes from "../routes/adminRoutes.js";
import { executeSafeFarmerDeletion } from "../controllers/adminKycController.js";
import mongoSanitize from "../middleware/mongoSanitize.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import { resetAllRateLimiters } from "../middleware/rateLimiter.js";
import {
  setKycStorageAdapterForTests,
  resetKycStorageAdapterForTests,
} from "../services/s3KycStorage.js";

import { runKycDocAccessWithPreOpen } from "../../frontent/src/utils/farmerKyc.js";
import {
  computeFarmerMetrics,
  computeWeeklyRevenueTrend,
  fetchFarmerPortfolioSnapshot,
} from "../../frontent/src/utils/farmerAnalytics.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTENT_DIR = path.resolve(__dirname, "../../frontent/src");
const FARMER_VERIFICATION_JSX_PATH = path.join(FRONTENT_DIR, "pages/admin/FarmerVerification.jsx");
const FARMER_DASHBOARD_JSX_PATH = path.join(FRONTENT_DIR, "pages/farmer/FarmerDashboard.jsx");
const EARNINGS_JSX_PATH = path.join(FRONTENT_DIR, "pages/farmer/Earnings.jsx");

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

const buildTestDbUri = () => {
  const base =
    process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market";
  return base.replace(/\/([^/?]+)(\?.*)?$/, "/terrafresh_step4d_e5_test$2");
};

const apiCall = async (baseUrl, method, routePath, token, body = null) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers["Content-Type"] = "application/json";

  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
};

describe("PHASE 8C STEP 4D-E5: Farmer & KYC Integration Remediation (M3, M1, M2)", () => {
  let httpServer;
  let baseUrl;
  let adminUser;
  let adminToken;
  let hashedPassword;
  let s3DeletedKeys;
  let failingKeys;

  before(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(buildTestDbUri());
    await mongoose.connection.dropDatabase();
    await KycApplication.createIndexes();
    await KycCleanupTask.createIndexes();

    const app = express();
    app.use(express.json());
    app.use(mongoSanitize());
    app.use("/api/admin", adminRoutes);
    app.use(notFound);
    app.use(errorHandler);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;

    hashedPassword = await bcrypt.hash("TestPass123!", 10);
    adminUser = await User.create({
      name: "E5 Admin",
      email: "e5_admin@test.com",
      password: hashedPassword,
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    adminToken = jwt.sign({ id: adminUser._id, role: "admin" }, JWT_SECRET, {
      expiresIn: "1h",
    });
  });

  beforeEach(async () => {
    resetAllRateLimiters();
    await KycApplication.deleteMany({});
    await KycCleanupTask.deleteMany({});
    await User.deleteMany({ _id: { $ne: adminUser._id } });

    s3DeletedKeys = [];
    failingKeys = new Set();

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => ({ key }),
      createPresignedDownloadUrl: async ({ key }) => ({
        url: `https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/${encodeURIComponent(
          key
        )}?X-Amz-Expires=90&X-Amz-Signature=e5test`,
        expiresInSeconds: 90,
      }),
      deletePrivateObject: async ({ key }) => {
        if (failingKeys.has(key)) {
          throw new Error(`Simulated S3 outage for ${key}`);
        }
        s3DeletedKeys.push(key);
      },
    });
  });

  after(async () => {
    resetKycStorageAdapterForTests();
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  // =========================================================================
  // TASK A — M3: SAFE FARMER DELETION & PERSISTENT KYC STORAGE CLEANUP
  // =========================================================================

  test("A1. Farmer deletion with no KYC application removes User cleanly with zero S3 calls", async () => {
    const farmer = await User.create({
      name: "No KYC Farmer",
      email: "e5_nokyc@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      isActive: true,
    });

    const res = await apiCall(baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.kycCleanup.status, "not_needed");
    assert.strictEqual(res.body.kycCleanup.deletedDocuments, 0);
    assert.strictEqual(s3DeletedKeys.length, 0);
    assert.strictEqual(await User.findById(farmer._id), null);
  });

  test("A2. Farmer deletion with multiple active KYC documents removes all S3 objects, KycApplication, and User without leaking keys", async () => {
    const farmer = await User.create({
      name: "Multi Doc Farmer",
      email: "e5_multidoc@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });

    const key1 = `kyc/${farmer._id.toString()}/doc-one-secret.pdf`;
    const key2 = `kyc/${farmer._id.toString()}/doc-two-secret.png`;

    await KycApplication.create({
      farmer: farmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "Multi Doc Farmer", phone: "+91 98765 00010" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: key1,
          originalName: "aadhaar.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          isActive: true,
          storageDeleted: false,
        },
        {
          docType: "land_record",
          storageKey: key2,
          originalName: "land.png",
          mimeType: "image/png",
          sizeBytes: 2048,
          isActive: true,
          storageDeleted: false,
        },
      ],
    });

    const res = await apiCall(baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.kycCleanup.status, "completed");
    assert.strictEqual(res.body.kycCleanup.deletedDocuments, 2);
    assert.deepStrictEqual(s3DeletedKeys.sort(), [key1, key2].sort());

    const rawRes = JSON.stringify(res.body);
    assert.strictEqual(rawRes.includes(key1), false);
    assert.strictEqual(rawRes.includes(key2), false);

    assert.strictEqual(await User.findById(farmer._id), null);
    assert.strictEqual(await KycApplication.findOne({ farmer: farmer._id }), null);

    const task = await KycCleanupTask.findOne({ farmerId: farmer._id }).lean();
    assert.ok(task);
    assert.strictEqual(task.status, "completed");
    assert.ok(task.documents.every((d) => d.storageDeleted === true && d.storageKey === ""));
  });

  test("A3. Already-deleted and superseded documents are handled cleanly without redundant S3 deletes", async () => {
    const farmer = await User.create({
      name: "Superseded Doc Farmer",
      email: "e5_superseded@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });

    const activeKey = `kyc/${farmer._id.toString()}/active-current.pdf`;
    await KycApplication.create({
      farmer: farmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "Superseded Doc Farmer", phone: "+91 98765 00011" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: "",
          originalName: "old.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512,
          status: "rejected",
          isActive: false,
          storageDeleted: true,
        },
        {
          docType: "pan_card",
          storageKey: activeKey,
          originalName: "new.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          status: "pending",
          isActive: true,
          storageDeleted: false,
        },
      ],
    });

    const res = await apiCall(baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.kycCleanup.deletedDocuments, 1);
    assert.deepStrictEqual(s3DeletedKeys, [activeKey]);
    assert.strictEqual(await KycApplication.findOne({ farmer: farmer._id }), null);
  });

  test("A4. S3 deletion failure persists a recoverable KycCleanupTask, removes DB records cleanly, and recovers via retry endpoint", async () => {
    const farmer = await User.create({
      name: "S3 Fail Farmer",
      email: "e5_s3fail@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });

    const okKey = `kyc/${farmer._id.toString()}/deleted-ok.pdf`;
    const brokenKey = `kyc/${farmer._id.toString()}/broken-key.pdf`;
    failingKeys.add(brokenKey);

    await KycApplication.create({
      farmer: farmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "S3 Fail Farmer", phone: "+91 98765 00012" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: okKey,
          originalName: "ok.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512,
          isActive: true,
          storageDeleted: false,
        },
        {
          docType: "land_record",
          storageKey: brokenKey,
          originalName: "broken.pdf",
          mimeType: "application/pdf",
          sizeBytes: 768,
          isActive: true,
          storageDeleted: false,
        },
      ],
    });

    const origConsoleError = console.error;
    const loggedEntries = [];
    console.error = (...args) => loggedEntries.push(args);

    let res;
    try {
      res = await apiCall(baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    } finally {
      console.error = origConsoleError;
    }

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.kycCleanup.status, "pending_retry");
    assert.strictEqual(res.body.kycCleanup.deletedDocuments, 1);
    assert.strictEqual(res.body.kycCleanup.pendingDocuments, 1);
    assert.ok(res.body.kycCleanup.taskId);
    assert.strictEqual(JSON.stringify(res.body).includes(brokenKey), false);

    // Log must be observable and must never expose raw storage keys or secrets
    assert.ok(loggedEntries.some((entry) => String(entry[0]).includes("KYC_DELETE_S3_CLEANUP_FAILED")));
    assert.strictEqual(JSON.stringify(loggedEntries).includes(brokenKey), false);

    // No orphaned User or KycApplication in queue
    assert.strictEqual(await User.findById(farmer._id), null);
    assert.strictEqual(await KycApplication.findOne({ farmer: farmer._id }), null);

    const pendingTask = await KycCleanupTask.findById(res.body.kycCleanup.taskId).lean();
    assert.strictEqual(pendingTask.status, "failed");
    assert.strictEqual(pendingTask.documents.length, 1);
    assert.strictEqual(pendingTask.documents[0].storageKey, brokenKey);
    assert.strictEqual(pendingTask.documents[0].storageDeleted, false);

    // Restore S3 and run recoverable retry endpoint
    failingKeys.clear();
    const retryRes = await apiCall(baseUrl, "POST", "/api/admin/kyc/cleanup/retry", adminToken, {});
    assert.strictEqual(retryRes.status, 200);
    assert.strictEqual(retryRes.body.attempted, 1);
    assert.strictEqual(retryRes.body.completed, 1);
    assert.strictEqual(retryRes.body.failed, 0);
    assert.ok(s3DeletedKeys.includes(brokenKey));

    const completedTask = await KycCleanupTask.findById(res.body.kycCleanup.taskId).lean();
    assert.strictEqual(completedTask.status, "completed");
    assert.strictEqual(completedTask.documents[0].storageKey, "");
    assert.strictEqual(completedTask.documents[0].storageDeleted, true);
  });

  test("A5. Database deletion failure leaves zero S3 objects deleted and preserves Farmer + KycApplication intact", async () => {
    const farmer = await User.create({
      name: "DB Fail Farmer",
      email: "e5_dbfail@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });

    const deletedKey = `kyc/${farmer._id.toString()}/cleaned-before-dbfail.pdf`;
    const app = await KycApplication.create({
      farmer: farmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "DB Fail Farmer", phone: "+91 98765 00013" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: deletedKey,
          originalName: "doc.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          isActive: true,
          storageDeleted: false,
        },
      ],
    });

    const delResult = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer,
      deps: {
        deleteUserFn: async () => {
          throw new Error("Simulated MongoDB write failure on User.deleteOne");
        },
      },
    });

    assert.strictEqual(delResult.statusCode, 500);
    assert.deepStrictEqual(s3DeletedKeys, []);

    // Surviving Farmer and KycApplication remain intact with untouched S3 storage reference
    assert.ok(await User.findById(farmer._id));
    const survivingApp = await KycApplication.findById(app._id).lean();
    assert.ok(survivingApp);
    assert.strictEqual(survivingApp.documents[0].storageDeleted, false);
    assert.strictEqual(survivingApp.documents[0].storageKey, deletedKey);

    const task = await KycCleanupTask.findOne({ farmerId: farmer._id }).lean();
    assert.strictEqual(task, null);
  });

  test("A6. Concurrent admin KYC review and farmer deletion leave zero orphaned KycApplication or User records", async () => {
    const farmer = await User.create({
      name: "Concurrent Race Farmer",
      email: "e5_race@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });

    const docKey = `kyc/${farmer._id.toString()}/race-doc.pdf`;
    const app = await KycApplication.create({
      farmer: farmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "Concurrent Race Farmer", phone: "+91 98765 00014" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: docKey,
          originalName: "race.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          isActive: true,
          storageDeleted: false,
        },
      ],
    });

    const [approveRes, deleteRes] = await Promise.all([
      apiCall(baseUrl, "PUT", `/api/admin/kyc/${app._id}/approve`, adminToken, {}),
      apiCall(baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
    ]);

    assert.strictEqual(deleteRes.status, 200);
    assert.ok([200, 404, 409, 500].includes(approveRes.status));
    assert.strictEqual(await User.findById(farmer._id), null);
    assert.strictEqual(await KycApplication.findById(app._id), null);
    assert.deepStrictEqual(s3DeletedKeys, [docKey]);
  });

  test("A7 & A8. Non-farmer deletion behavior, self/admin guards, and unauthorized protection remain intact", async () => {
    const consumer = await User.create({
      name: "Regular Consumer",
      email: "e5_consumer@test.com",
      password: hashedPassword,
      role: "consumer",
      isVerified: true,
      isActive: true,
    });

    const unauthFarmer = await User.create({
      name: "Auth Target Farmer",
      email: "e5_authfarmer@test.com",
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      isActive: true,
    });
    const farmerToken = jwt.sign({ id: unauthFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const consumerToken = jwt.sign({ id: consumer._id, role: "consumer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    // Unauthenticated & non-admin callers rejected cleanly
    assert.strictEqual(
      (await apiCall(baseUrl, "DELETE", `/api/admin/users/${unauthFarmer._id}`, null)).status,
      401
    );
    assert.strictEqual(
      (await apiCall(baseUrl, "DELETE", `/api/admin/users/${unauthFarmer._id}`, farmerToken)).status,
      403
    );
    assert.strictEqual(
      (await apiCall(baseUrl, "DELETE", `/api/admin/users/${unauthFarmer._id}`, consumerToken)).status,
      403
    );
    assert.strictEqual(
      (await apiCall(baseUrl, "POST", "/api/admin/kyc/cleanup/retry", farmerToken, {})).status,
      403
    );

    // Self-deletion & admin deletion still blocked
    assert.strictEqual(
      (await apiCall(baseUrl, "DELETE", `/api/admin/users/${adminUser._id}`, adminToken)).status,
      400
    );

    // Invalid ID returns 400 safely
    assert.strictEqual(
      (await apiCall(baseUrl, "DELETE", "/api/admin/users/not-an-id", adminToken)).status,
      400
    );

    // Non-farmer consumer deletion succeeds normally with no KYC cleanup errors
    const delConsumer = await apiCall(
      baseUrl,
      "DELETE",
      `/api/admin/users/${consumer._id}`,
      adminToken
    );
    assert.strictEqual(delConsumer.status, 200);
    assert.strictEqual(await User.findById(consumer._id), null);
  });

  // =========================================================================
  // TASK B — M1: ADMIN KYC DOCUMENT POPUP RELIABILITY
  // =========================================================================

  test("B1-B6. [M1] Admin popup flow handles delayed navigation, blocked popups, closed popups, invalid URLs, API errors, and stale cancellation", async () => {
    const trustedUrl =
      "https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/kyc/1/admin-doc.pdf?X-Amz-Expires=90&X-Amz-Signature=ok";

    // 1. Delayed successful navigation sets opener = null synchronously and navigates after async fetch
    const replaced = [];
    let closedCount = 0;
    const delayedPopup = {
      opener: { origin: "https://terrafresh.local" },
      closed: false,
      location: { replace: (url) => replaced.push(url) },
      close: () => {
        delayedPopup.closed = true;
        closedCount += 1;
      },
    };
    let onPreOpenCaptured = null;
    const okRes = await runKycDocAccessWithPreOpen({
      openWindow: () => delayedPopup,
      onPreOpen: (p) => {
        onPreOpenCaptured = p;
        assert.strictEqual(p.opener, null, "opener must be severed synchronously");
      },
      fetchAccessUrl: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return { url: trustedUrl, expiresInSeconds: 90 };
      },
    });
    assert.strictEqual(onPreOpenCaptured, delayedPopup);
    assert.deepStrictEqual(okRes, { status: "opened", url: "", error: "" });
    assert.deepStrictEqual(replaced, [trustedUrl]);
    assert.strictEqual(closedCount, 0);

    // 2. Popup blocked (null) returns fallback state cleanly
    const blockedRes = await runKycDocAccessWithPreOpen({
      openWindow: () => null,
      fetchAccessUrl: async () => ({ url: trustedUrl }),
    });
    assert.deepStrictEqual(blockedRes, {
      status: "fallback",
      url: trustedUrl,
      error: "",
    });

    // 3. Closed popup before API finishes returns fallback URL cleanly
    const earlyClosedPopup = {
      opener: null,
      closed: true,
      location: { replace: () => assert.fail("Must not navigate closed tab") },
      close: () => assert.fail("Must not close already-closed tab"),
    };
    const closedRes = await runKycDocAccessWithPreOpen({
      openWindow: () => earlyClosedPopup,
      fetchAccessUrl: async () => ({ url: trustedUrl }),
    });
    assert.deepStrictEqual(closedRes, {
      status: "fallback",
      url: trustedUrl,
      error: "",
    });

    // 4. Invalid / untrusted URL closes placeholder popup cleanly without exposing fallback
    let invalidClosed = false;
    const invalidPopup = {
      opener: null,
      closed: false,
      location: { replace: () => assert.fail("Must never navigate untrusted URL") },
      close: () => {
        invalidPopup.closed = true;
        invalidClosed = true;
      },
    };
    const invalidRes = await runKycDocAccessWithPreOpen({
      openWindow: () => invalidPopup,
      fetchAccessUrl: async () => ({ url: "https://evil.example.net/steal.pdf" }),
    });
    assert.strictEqual(invalidRes.status, "invalid_url");
    assert.strictEqual(invalidClosed, true);

    // 5. API failure closes placeholder popup cleanly
    let errClosed = false;
    const errPopup = {
      opener: null,
      closed: false,
      close: () => {
        errPopup.closed = true;
        errClosed = true;
      },
    };
    const errRes = await runKycDocAccessWithPreOpen({
      openWindow: () => errPopup,
      fetchAccessUrl: async () => {
        throw new Error("Simulated 409 Conflict");
      },
    });
    assert.strictEqual(errRes.status, "error");
    assert.strictEqual(errClosed, true);

    // 6. Stale response / selection change or unmount cancels navigation and closes placeholder tab
    let staleClosed = false;
    const stalePopup = {
      opener: null,
      closed: false,
      location: { replace: () => assert.fail("Must not navigate stale tab") },
      close: () => {
        stalePopup.closed = true;
        staleClosed = true;
      },
    };
    let stillActive = true;
    const staleRes = await runKycDocAccessWithPreOpen({
      openWindow: () => stalePopup,
      isStillActive: () => stillActive,
      fetchAccessUrl: async () => {
        stillActive = false; // Simulate admin switching selected application mid-request
        return { url: trustedUrl };
      },
    });
    assert.deepStrictEqual(staleRes, { status: "cancelled", url: "", error: "" });
    assert.strictEqual(staleClosed, true);

    // Source-level JSX wiring checks for FarmerVerification.jsx (React DOM tests unavailable in repo)
    const adminSrc = fs.readFileSync(FARMER_VERIFICATION_JSX_PATH, "utf8");
    assert.ok(adminSrc.includes("runKycDocAccessWithPreOpen"));
    assert.ok(adminSrc.includes("inspectingDocRef.current"));
    assert.ok(adminSrc.includes("inspectionRequestIdRef.current"));
    assert.ok(adminSrc.includes("resetDocumentAccessState"));
    assert.ok(adminSrc.includes("Your browser blocked the document popup."));
    assert.ok(adminSrc.includes('target="_blank"'));
    assert.ok(adminSrc.includes('rel="noopener noreferrer"'));
    assert.strictEqual(adminSrc.includes("localStorage"), false);
    assert.strictEqual(adminSrc.includes("sessionStorage"), false);
  });

  // =========================================================================
  // TASK C — M2: DASHBOARD & EARNINGS API ERROR HANDLING
  // =========================================================================

  test("C1-C8. [M2] Dashboard & Earnings Promise.allSettled evaluation handles empty data, partial/total failures, retries, stale requests, and unmounts", async () => {
    const sampleOrder = {
      _id: "ord_1",
      createdAt: new Date().toISOString(),
      paymentMethod: "COD",
      paymentStatus: "completed",
      status: "delivered",
      items: [
        {
          seller: "farmer_1",
          price: 120,
          quantity: 3,
          fulfillmentStatus: "delivered",
        },
      ],
    };

    // 1. Both requests succeed with genuine empty data -> status: ok, genuine ₹0 metrics preserved
    const emptySnapshot = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => [],
      fetchOrders: async () => [],
    });
    assert.strictEqual(emptySnapshot.status, "ok");
    assert.strictEqual(emptySnapshot.productsOk, true);
    assert.strictEqual(emptySnapshot.ordersOk, true);
    assert.strictEqual(emptySnapshot.errorMessage, "");
    const emptyMetrics = computeFarmerMetrics(emptySnapshot.orders, "farmer_1", []);
    assert.strictEqual(emptyMetrics.grossRevenue, 0);
    assert.strictEqual(emptyMetrics.totalFarmerOrders, 0);

    // 2. Products API rejects while Orders API succeeds -> partial status, orders metrics still accurate
    const prodsFailSnapshot = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => {
        throw new Error("Products 503");
      },
      fetchOrders: async () => [sampleOrder],
    });
    assert.strictEqual(prodsFailSnapshot.status, "partial");
    assert.strictEqual(prodsFailSnapshot.productsOk, false);
    assert.strictEqual(prodsFailSnapshot.ordersOk, true);
    assert.match(prodsFailSnapshot.errorMessage, /Products 503/);
    assert.strictEqual(
      computeFarmerMetrics(prodsFailSnapshot.orders, "farmer_1", []).grossRevenue,
      360
    );
    assert.ok(
      Array.isArray(computeWeeklyRevenueTrend(prodsFailSnapshot.orders, "farmer_1", []))
    );

    // 3. Orders API rejects while Products API succeeds -> partial status, products retained, orders flagged unavailable
    const ordersFailSnapshot = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => [{ _id: "prod_1" }],
      fetchOrders: async () => {
        throw new Error("Orders gateway timeout");
      },
    });
    assert.strictEqual(ordersFailSnapshot.status, "partial");
    assert.strictEqual(ordersFailSnapshot.productsOk, true);
    assert.strictEqual(ordersFailSnapshot.ordersOk, false);
    assert.strictEqual(ordersFailSnapshot.products.length, 1);
    assert.strictEqual(ordersFailSnapshot.orders, null);
    assert.match(ordersFailSnapshot.errorMessage, /Orders gateway timeout/);

    // 4. Both APIs reject (and missing token) -> status: error (never fake ₹0)
    const bothFailSnapshot = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => {
        throw new Error("DB down");
      },
      fetchOrders: async () => {
        throw new Error("DB down");
      },
    });
    assert.strictEqual(bothFailSnapshot.status, "error");
    assert.strictEqual(bothFailSnapshot.productsOk, false);
    assert.strictEqual(bothFailSnapshot.ordersOk, false);
    assert.ok(bothFailSnapshot.errorMessage.length > 0);

    const noTokenSnapshot = await fetchFarmerPortfolioSnapshot({
      token: null,
      fetchProducts: async () => assert.fail("Must not call API without token"),
      fetchOrders: async () => assert.fail("Must not call API without token"),
    });
    assert.strictEqual(noTokenSnapshot.status, "error");
    assert.match(noTokenSnapshot.errorMessage, /missing/i);

    // 6. Retry succeeds after transient failure
    let attempt = 0;
    const flakyOrdersFetch = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("Transient 502");
      return [sampleOrder];
    };
    const firstTry = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => [{ _id: "prod_1" }],
      fetchOrders: flakyOrdersFetch,
    });
    assert.strictEqual(firstTry.status, "partial");
    const retryTry = await fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      fetchProducts: async () => [{ _id: "prod_1" }],
      fetchOrders: flakyOrdersFetch,
    });
    assert.strictEqual(retryTry.status, "ok");
    assert.strictEqual(retryTry.orders.length, 1);

    // 7. Stale response arriving after newer request is suppressed
    let activeFetchId = 1;
    const stalePromise = fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      isStale: () => activeFetchId !== 1,
      fetchProducts: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return [];
      },
      fetchOrders: async () => [],
    });
    activeFetchId = 2; // Newer request starts before request 1 finishes
    const newerPromise = fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      isStale: () => activeFetchId !== 2,
      fetchProducts: async () => [{ _id: "newer_prod" }],
      fetchOrders: async () => [sampleOrder],
    });
    const [staleOut, newerOut] = await Promise.all([stalePromise, newerPromise]);
    assert.strictEqual(staleOut.stale, true);
    assert.strictEqual(newerOut.stale, false);
    assert.strictEqual(newerOut.status, "ok");

    // 8. Component unmount during in-flight request suppresses state update cleanly
    let mounted = true;
    const unmountPromise = fetchFarmerPortfolioSnapshot({
      token: "valid-jwt",
      isStale: () => !mounted,
      fetchProducts: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return [{ _id: "late_prod" }];
      },
      fetchOrders: async () => [sampleOrder],
    });
    mounted = false;
    const unmountOut = await unmountPromise;
    assert.strictEqual(unmountOut.stale, true);

    // Source-level JSX checks verifying FarmerDashboard.jsx & Earnings.jsx wire shared snapshot handling,
    // unmount/stale guards, and honest unavailable UI instead of fake ₹0 cards (React DOM tests unavailable)
    const dashboardSrc = fs.readFileSync(FARMER_DASHBOARD_JSX_PATH, "utf8");
    const earningsSrc = fs.readFileSync(EARNINGS_JSX_PATH, "utf8");
    for (const [label, src] of [
      ["FarmerDashboard.jsx", dashboardSrc],
      ["Earnings.jsx", earningsSrc],
    ]) {
      assert.ok(src.includes("fetchFarmerPortfolioSnapshot"), `${label} must use shared snapshot helper`);
      assert.ok(src.includes("mountedRef.current"), `${label} must guard mounted state updates`);
      assert.ok(src.includes("fetchIdRef.current"), `${label} must guard against stale request races`);
      assert.ok(src.includes("dataAvailability.ordersOk"), `${label} must inspect orders availability`);
      assert.ok(src.includes("Retry"), `${label} must provide visible retry UI`);
    }
  });
});
