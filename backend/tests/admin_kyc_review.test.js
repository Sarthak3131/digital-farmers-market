import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import http from "node:http";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";
import adminRoutes from "../routes/adminRoutes.js";
import farmerRoutes from "../routes/farmerRoutes.js";
import mongoSanitize from "../middleware/mongoSanitize.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import { resetAllRateLimiters } from "../middleware/rateLimiter.js";
import {
  setKycStorageAdapterForTests,
  resetKycStorageAdapterForTests,
} from "../services/s3KycStorage.js";

dotenv.config();

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

const buildTestDbUri = () => {
  const base =
    process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market";
  return base.replace(/\/([^/?]+)(\?.*)?$/, "/terrafresh_admin_kyc_e3c_test$2");
};

const VALID_PDF_BUFFER = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "latin1"
);

const buildMultipartBody = ({
  fileBuffer = VALID_PDF_BUFFER,
  filename = "id-proof.pdf",
  mimeType = "application/pdf",
  fields = {},
} = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append("document", new Blob([fileBuffer], { type: mimeType }), filename);
  return form;
};

describe("PHASE 8C STEP 4D-E3-C: Admin KYC Review Queue, CAS & H1 Sync (Mocked S3 + Real Express/MongoDB)", () => {
  let httpServer;
  let baseUrl;
  let admin1, admin2, consumerUser, unsubmittedFarmer, legacyFarmer;
  let pendingFarmer1, pendingFarmer2, resubmitFarmer;
  let admin1Token, admin2Token, consumerToken, unsubmittedFarmerToken, resubmitFarmerToken;
  let s3Calls;

  before(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(buildTestDbUri());
    await mongoose.connection.dropDatabase();
    await KycApplication.createIndexes();

    const app = express();
    app.use(express.json());
    app.use(mongoSanitize());
    app.use("/api/admin", adminRoutes);
    app.use("/api/farmer", farmerRoutes);
    app.use(notFound);
    app.use(errorHandler);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const hashedPassword = await bcrypt.hash("TestPass123!", 10);

    admin1 = await User.create({
      name: "Admin Reviewer One",
      email: "e3c_admin1@test.com",
      password: hashedPassword,
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    admin2 = await User.create({
      name: "Admin Reviewer Two",
      email: "e3c_admin2@test.com",
      password: hashedPassword,
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    consumerUser = await User.create({
      name: "Consumer Viewer",
      email: "e3c_consumer@test.com",
      password: hashedPassword,
      role: "consumer",
      isVerified: true,
      isActive: true,
    });
    unsubmittedFarmer = await User.create({
      name: "Unsubmitted Farmer",
      email: "e3c_unsubmitted@test.com",
      password: hashedPassword,
      phone: "+91 98765 00001",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      farmName: "Not Submitted Farm",
      isActive: true,
    });
    legacyFarmer = await User.create({
      name: "Legacy User-Only Farmer",
      email: "e3c_legacy@test.com",
      password: hashedPassword,
      phone: "+91 98765 00002",
      role: "farmer",
      isVerified: false,
      isActive: true,
      farmName: "Legacy Orchards",
      documents: [
        {
          docType: "Aadhar",
          url: "https://example.com/legacy-aadhar.pdf",
          status: "pending",
          idNumber: "XXXX-XXXX-8888",
        },
      ],
    });
    pendingFarmer1 = await User.create({
      name: "Pending Farmer Alpha",
      email: "e3c_alpha@test.com",
      password: hashedPassword,
      phone: "+91 98765 10001",
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      farmName: "Alpha Vineyards",
      isActive: true,
    });
    pendingFarmer2 = await User.create({
      name: "Pending Farmer Beta",
      email: "e3c_beta@test.com",
      password: hashedPassword,
      phone: "+91 98765 10002",
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      farmName: "Beta Hydroponics",
      isActive: true,
    });
    resubmitFarmer = await User.create({
      name: "Resubmit Cycle Farmer",
      email: "e3c_resubmit@test.com",
      password: hashedPassword,
      phone: "+91 98765 10003",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      farmName: "Gamma Produce",
      isActive: true,
    });

    admin1Token = jwt.sign({ id: admin1._id, role: "admin" }, JWT_SECRET, { expiresIn: "1h" });
    admin2Token = jwt.sign({ id: admin2._id, role: "admin" }, JWT_SECRET, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: consumerUser._id, role: "consumer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    unsubmittedFarmerToken = jwt.sign(
      { id: unsubmittedFarmer._id, role: "farmer" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
    resubmitFarmerToken = jwt.sign(
      { id: resubmitFarmer._id, role: "farmer" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
  });

  beforeEach(() => {
    resetAllRateLimiters();
    s3Calls = { uploaded: [], signed: [], deleted: [] };
    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key, body, contentType }) => {
        s3Calls.uploaded.push({ key, size: body.length, contentType });
        return { key };
      },
      createPresignedDownloadUrl: async ({ key, fileName, mimeType }) => {
        s3Calls.signed.push({ key, fileName, mimeType });
        return {
          url: `https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/${encodeURIComponent(
            key
          )}?X-Amz-Expires=90&X-Amz-Signature=mock`,
          expiresInSeconds: 90,
        };
      },
      deletePrivateObject: async ({ key }) => {
        s3Calls.deleted.push({ key });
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

  test("1. Pending queue includes actual pending_review applications only, protects private fields, and matches dashboard stats", async () => {
    await KycApplication.create([
      {
        farmer: pendingFarmer1._id,
        status: "pending_review",
        submittedAt: new Date(Date.now() - 10_000),
        applicantDetails: {
          fullName: "Pending Farmer Alpha",
          phone: "+91 98765 10001",
          panMasked: "ABCDE****F",
          farmName: "Alpha Vineyards",
          farmSizeAcres: 6.5,
          primaryCrop: "Grapes",
          farmAddress: { city: "Nashik", state: "Maharashtra", pincode: "422001" },
        },
        documents: [
          {
            docType: "identity_proof",
            storageKey: `kyc/${pendingFarmer1._id}/secret-doc-1.pdf`,
            originalName: "alpha-id.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            status: "pending",
            isActive: true,
          },
          {
            docType: "land_record",
            storageKey: "",
            originalName: "old-rejected.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            status: "rejected",
            isActive: false,
            storageDeleted: true,
          },
        ],
      },
      {
        farmer: pendingFarmer2._id,
        status: "pending_review",
        submittedAt: new Date(),
        applicantDetails: {
          fullName: "Pending Farmer Beta",
          phone: "+91 98765 10002",
          farmName: "Beta Hydroponics",
        },
        documents: [
          {
            docType: "pan_card",
            storageKey: `kyc/${pendingFarmer2._id}/secret-doc-2.png`,
            originalName: "beta-pan.png",
            mimeType: "image/png",
            sizeBytes: 4096,
            status: "pending",
            isActive: true,
          },
        ],
      },
    ]);

    const res = await fetch(`${baseUrl}/api/admin/kyc?limit=1&page=1`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();

    assert.strictEqual(body.applications.length, 1);
    assert.strictEqual(body.pagination.total, 2);
    assert.strictEqual(body.pagination.limit, 1);
    assert.strictEqual(body.pagination.totalPages, 2);
    assert.strictEqual(body.pagination.hasMore, true);

    const first = body.applications[0];
    assert.strictEqual(first.status, "pending_review");
    assert.strictEqual(first.farmer.password, undefined);
    assert.strictEqual(first.farmer.documents, undefined);
    assert.strictEqual(first.documents[0].storageKey, undefined);
    assert.strictEqual(first.documents[0].url, undefined);

    // Search filter narrows to Alpha Vineyards and never returns unsubmittedFarmer or legacyFarmer
    const searchRes = await fetch(`${baseUrl}/api/admin/kyc?search=Alpha`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.strictEqual(searchBody.applications.length, 1);
    assert.strictEqual(searchBody.applications[0].farmer._id, pendingFarmer1._id.toString());

    // Limit > 50 clamped cleanly; invalid status rejected 400
    const badStatusRes = await fetch(`${baseUrl}/api/admin/kyc?status=invalid_state`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(badStatusRes.status, 400);

    // Dashboard stats count ONLY submitted pending_review applications in verificationQueue
    const statsRes = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(statsRes.status, 200);
    const stats = await statsRes.json();
    assert.strictEqual(stats.verificationQueue, 2);
    assert.ok(stats.unverifiedFarmers >= 4, "Unsubmitted + legacy + pending unverified farmers counted separately");
  });

  test("2. Admin-only authorization rejects unauthenticated (401), consumer (403), and farmer (403) callers", async () => {
    const app1 = await KycApplication.findOne({ farmer: pendingFarmer1._id }).lean();
    const docId = app1.documents[0]._id.toString();

    const endpoints = [
      { method: "GET", url: `${baseUrl}/api/admin/kyc` },
      { method: "GET", url: `${baseUrl}/api/admin/kyc/${app1._id}` },
      { method: "GET", url: `${baseUrl}/api/admin/kyc/${app1._id}/documents/${docId}/access` },
      { method: "PUT", url: `${baseUrl}/api/admin/kyc/${app1._id}/approve` },
      { method: "PUT", url: `${baseUrl}/api/admin/kyc/${app1._id}/reject`, body: { reason: "No auth" } },
    ];

    for (const ep of endpoints) {
      const unauth = await fetch(ep.url, {
        method: ep.method,
        headers: ep.body ? { "Content-Type": "application/json" } : {},
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.strictEqual(unauth.status, 401);

      const asConsumer = await fetch(ep.url, {
        method: ep.method,
        headers: {
          Authorization: `Bearer ${consumerToken}`,
          ...(ep.body ? { "Content-Type": "application/json" } : {}),
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.strictEqual(asConsumer.status, 403);

      const asFarmer = await fetch(ep.url, {
        method: ep.method,
        headers: {
          Authorization: `Bearer ${unsubmittedFarmerToken}`,
          ...(ep.body ? { "Content-Type": "application/json" } : {}),
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.strictEqual(asFarmer.status, 403);
    }

    assert.strictEqual(s3Calls.signed.length, 0);
  });

  test("3. Application detail & document access verify ownership, active status, reviewability, and short-lived private signed URL", async () => {
    const app1 = await KycApplication.findOne({ farmer: pendingFarmer1._id }).lean();
    const app2 = await KycApplication.findOne({ farmer: pendingFarmer2._id }).lean();
    const activeDocId = app1.documents[0]._id.toString();
    const deletedOldDocId = app1.documents[1]._id.toString();
    const foreignDocId = app2.documents[0]._id.toString();

    const detailRes = await fetch(`${baseUrl}/api/admin/kyc/${app1._id}`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.strictEqual(detailJson.application.documents[0].storageKey, undefined);
    assert.strictEqual(detailJson.application.applicantDetails.panMasked, "ABCDE****F");

    // Active doc in pending_review -> 200 signed URL + no-store
    const accessRes = await fetch(
      `${baseUrl}/api/admin/kyc/${app1._id}/documents/${activeDocId}/access`,
      { headers: { Authorization: `Bearer ${admin1Token}` } }
    );
    assert.strictEqual(accessRes.status, 200);
    assert.strictEqual(accessRes.headers.get("cache-control"), "no-store");
    const accessJson = await accessRes.json();
    assert.ok(accessJson.url.includes("X-Amz-Expires=90"));
    assert.strictEqual(accessJson.storageKey, undefined);
    assert.strictEqual(s3Calls.signed.length, 1);

    // Document belonging to a different application -> 404 without S3 call
    const mismatchRes = await fetch(
      `${baseUrl}/api/admin/kyc/${app1._id}/documents/${foreignDocId}/access`,
      { headers: { Authorization: `Bearer ${admin1Token}` } }
    );
    assert.strictEqual(mismatchRes.status, 404);

    // Superseded / deleted old document -> 404 without S3 call
    const deletedDocRes = await fetch(
      `${baseUrl}/api/admin/kyc/${app1._id}/documents/${deletedOldDocId}/access`,
      { headers: { Authorization: `Bearer ${admin1Token}` } }
    );
    assert.strictEqual(deletedDocRes.status, 404);
    assert.strictEqual(s3Calls.signed.length, 1);
  });

  test("4. Approval updates KycApplication and User atomically, keeps superseded doc rejected, and closes document access", async () => {
    const app1 = await KycApplication.findOne({ farmer: pendingFarmer1._id }).lean();

    const approveRes = await fetch(`${baseUrl}/api/admin/kyc/${app1._id}/approve`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${admin1Token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ note: "Documents verified cleanly" }),
    });
    assert.strictEqual(approveRes.status, 200);
    const json = await approveRes.json();
    assert.strictEqual(json.isVerified, true);
    assert.strictEqual(json.kycStatus, "verified");
    assert.strictEqual(json.application.status, "verified");
    assert.strictEqual(json.application.reviewedBy._id, admin1._id.toString());
    assert.strictEqual(json.application.documents[0].status, "valid");
    assert.strictEqual(json.application.documents[1].status, "rejected");

    const dbUser = await User.findById(pendingFarmer1._id).lean();
    assert.strictEqual(dbUser.isVerified, true);
    assert.strictEqual(dbUser.kycStatus, "verified");

    // Once approved, application is no longer reviewable -> document access returns 409
    const closedAccess = await fetch(
      `${baseUrl}/api/admin/kyc/${app1._id}/documents/${app1.documents[0]._id}/access`,
      { headers: { Authorization: `Bearer ${admin1Token}` } }
    );
    assert.strictEqual(closedAccess.status, 409);
    assert.strictEqual(s3Calls.signed.length, 0);
  });

  test("5. Missing or invalid rejection reason returns 400; concurrent admin review returns 409 for loser", async () => {
    const app2 = await KycApplication.findOne({ farmer: pendingFarmer2._id }).lean();

    for (const badBody of [{}, { reason: "   " }, { reason: "x".repeat(501) }]) {
      const badRes = await fetch(`${baseUrl}/api/admin/kyc/${app2._id}/reject`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${admin1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(badBody),
      });
      assert.strictEqual(badRes.status, 400);
    }

    // Two admins race simultaneously: admin1 approves while admin2 rejects
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/admin/kyc/${app2._id}/approve`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${admin1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ note: "Admin 1 approve" }),
      }),
      fetch(`${baseUrl}/api/admin/kyc/${app2._id}/reject`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${admin2Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Admin 2 simultaneous reject" }),
      }),
    ]);

    const sorted = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepStrictEqual(sorted, [200, 409]);

    const finalApp = await KycApplication.findById(app2._id).lean();
    assert.strictEqual(finalApp.decisionHistory.length, 1);
    const dbFarmer2 = await User.findById(pendingFarmer2._id).lean();
    assert.strictEqual(dbFarmer2.kycStatus, finalApp.status);
    assert.strictEqual(dbFarmer2.isVerified, finalApp.status === "verified");
  });

  test("6. Failed User synchronization rolls back KycApplication cleanly and returns 500 without false success", async () => {
    // Submit via farmer KYC route so we have a fresh pending application
    const subRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${resubmitFarmerToken}` },
      body: buildMultipartBody({ fields: { docType: "identity_proof" } }),
    });
    assert.strictEqual(subRes.status, 201);
    const subJson = await subRes.json();
    const appId = subJson.application._id;

    const origUpdateOne = User.updateOne.bind(User);
    User.updateOne = async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 });
    try {
      const failApprove = await fetch(`${baseUrl}/api/admin/kyc/${appId}/approve`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${admin1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      assert.strictEqual(failApprove.status, 500);
    } finally {
      User.updateOne = origUpdateOne;
    }

    // Application rolled back cleanly to pending_review with User intact
    const afterFailApp = await KycApplication.findById(appId).lean();
    assert.strictEqual(afterFailApp.status, "pending_review");
    assert.strictEqual(afterFailApp.reviewedBy, null);
    assert.strictEqual(afterFailApp.documents[0].status, "pending");
    const afterFailUser = await User.findById(resubmitFarmer._id).lean();
    assert.strictEqual(afterFailUser.isVerified, false);
    assert.strictEqual(afterFailUser.kycStatus, "pending_review");
  });

  test("7. Rejection + H1 fix via /api/admin/farmers/:id/reject allows farmer resubmission back into pending queue", async () => {
    const app = await KycApplication.findOne({ farmer: resubmitFarmer._id }).lean();
    const firstDocKey = app.documents[0].storageKey;

    // Missing reason rejected 400 even on legacy /farmers/:id/reject when KycApplication exists
    const noReasonRes = await fetch(`${baseUrl}/api/admin/farmers/${resubmitFarmer._id}/reject`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${admin1Token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(noReasonRes.status, 400);

    // Valid rejection synchronizes BOTH User and KycApplication (fixing H1)
    const rejectRes = await fetch(`${baseUrl}/api/admin/farmers/${resubmitFarmer._id}/reject`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${admin1Token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason: "Document image cropped on right edge." }),
    });
    assert.strictEqual(rejectRes.status, 200);
    const rejectJson = await rejectRes.json();
    assert.strictEqual(rejectJson.isVerified, false);
    assert.strictEqual(rejectJson.kycStatus, "rejected");
    assert.strictEqual(rejectJson.application.status, "rejected");
    assert.strictEqual(
      rejectJson.application.rejectionReason,
      "Document image cropped on right edge."
    );

    // Farmer resubmits cleanly and re-enters pending_review queue
    const resubRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${resubmitFarmerToken}` },
      body: buildMultipartBody({ filename: "uncropped.pdf", fields: { docType: "land_record" } }),
    });
    assert.strictEqual(resubRes.status, 200);
    assert.deepStrictEqual(
      s3Calls.deleted.map((d) => d.key),
      [firstDocKey]
    );

    const queueRes = await fetch(`${baseUrl}/api/admin/kyc?status=pending_review`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    const queueJson = await queueRes.json();
    assert.strictEqual(queueJson.applications.length, 1);
    assert.strictEqual(queueJson.applications[0].farmer._id, resubmitFarmer._id.toString());
    assert.strictEqual(queueJson.applications[0].documents.length, 2);

    // Admin approves via /farmers/:id/verify -> updates KycApplication + User atomically
    const verifyRes = await fetch(`${baseUrl}/api/admin/farmers/${resubmitFarmer._id}/verify`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin2Token}` },
    });
    assert.strictEqual(verifyRes.status, 200);
    const finalDbApp = await KycApplication.findOne({ farmer: resubmitFarmer._id }).lean();
    assert.strictEqual(finalDbApp.status, "verified");
    assert.strictEqual(finalDbApp.documents[0].status, "valid");
    assert.strictEqual(finalDbApp.documents[1].status, "rejected");

    const finalQueueRes = await fetch(`${baseUrl}/api/admin/kyc?status=pending_review`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual((await finalQueueRes.json()).applications.length, 0);
  });

  test("8. Legacy farmer without KycApplication remains supported on /api/admin/farmers/:id verify and reject", async () => {
    const vRes = await fetch(`${baseUrl}/api/admin/farmers/${legacyFarmer._id}/verify`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(vRes.status, 200);
    const vJson = await vRes.json();
    assert.strictEqual(vJson.isVerified, true);
    assert.strictEqual(vJson.kycStatus, "verified");
    assert.strictEqual(await KycApplication.findOne({ farmer: legacyFarmer._id }).lean(), null);

    const rRes = await fetch(`${baseUrl}/api/admin/farmers/${legacyFarmer._id}/reject`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(rRes.status, 200);
    const rJson = await rRes.json();
    assert.strictEqual(rJson.isVerified, false);
    assert.strictEqual(rJson.kycStatus, "rejected");

    const dbLegacy = await User.findById(legacyFarmer._id).lean();
    assert.strictEqual(dbLegacy.documents[0].status, "rejected");
    assert.strictEqual(await KycApplication.findOne({ farmer: legacyFarmer._id }).lean(), null);
  });

  test("9. [E6A Finding 1] Active legacy farmer verifies cleanly while deleting legacy farmer returns 409 without modification", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);

    const activeLegacy = await User.create({
      name: "Active Legacy Verify Farmer",
      email: `e6a_active_legacy_${Date.now()}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      deletionStatus: "active",
      isActive: true,
      documents: [{ docType: "Aadhar", url: "https://example.invalid/doc1", status: "pending" }],
    });

    const deletingLegacy = await User.create({
      name: "Deleting Legacy Farmer",
      email: `e6a_deleting_legacy_${Date.now()}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      deletionStatus: "deleting",
      isActive: false,
      documents: [{ docType: "Aadhar", url: "https://example.invalid/doc2", status: "pending" }],
    });

    const activeRes = await fetch(`${baseUrl}/api/admin/farmers/${activeLegacy._id}/verify`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(activeRes.status, 200);
    const activeJson = await activeRes.json();
    assert.strictEqual(activeJson.isVerified, true);
    assert.strictEqual(activeJson.kycStatus, "verified");

    const dbActive = await User.findById(activeLegacy._id).lean();
    assert.strictEqual(dbActive.isVerified, true);
    assert.strictEqual(dbActive.kycStatus, "verified");
    assert.strictEqual(dbActive.documents[0].status, "valid");

    const delRes = await fetch(`${baseUrl}/api/admin/farmers/${deletingLegacy._id}/verify`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    assert.strictEqual(delRes.status, 409);

    const dbDeleting = await User.findById(deletingLegacy._id).lean();
    assert.strictEqual(dbDeleting.deletionStatus, "deleting");
    assert.strictEqual(dbDeleting.isVerified, false);
    assert.strictEqual(dbDeleting.kycStatus, "not_submitted");
    assert.strictEqual(dbDeleting.documents[0].status, "pending");
  });

  test("10. [E6A Finding 1] Concurrent deletion/verification race cannot leave a deleting legacy farmer newly verified", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const racedFarmer = await User.create({
      name: "Raced Legacy Farmer",
      email: `e6a_raced_legacy_${Date.now()}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      deletionStatus: "active",
      isActive: true,
      documents: [{ docType: "Aadhar", url: "https://example.invalid/race", status: "pending" }],
    });

    // Deterministic interleaving: initial read observes active farmer, concurrent deletion flips
    // deletionStatus="deleting" before atomic findOneAndUpdate executes.
    const origFindOne = User.findOne.bind(User);
    let flippedConcurrently = false;
    User.findOne = function (conditions, ...args) {
      const query = origFindOne(conditions, ...args);
      if (
        !flippedConcurrently &&
        conditions &&
        String(conditions._id) === racedFarmer._id.toString() &&
        conditions.role === "farmer" &&
        !conditions.deletionStatus
      ) {
        flippedConcurrently = true;
        const origLean = query.lean.bind(query);
        query.lean = async () => {
          const snapshot = await origLean();
          await User.updateOne(
            { _id: racedFarmer._id },
            { $set: { deletionStatus: "deleting", isActive: false } }
          );
          return snapshot;
        };
      }
      return query;
    };

    try {
      const raceRes = await fetch(`${baseUrl}/api/admin/farmers/${racedFarmer._id}/verify`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${admin1Token}` },
      });
      assert.strictEqual(raceRes.status, 409);
      assert.strictEqual(flippedConcurrently, true);
    } finally {
      User.findOne = origFindOne;
    }

    const afterRace = await User.findById(racedFarmer._id).lean();
    assert.strictEqual(afterRace.deletionStatus, "deleting");
    assert.strictEqual(afterRace.isVerified, false);
    assert.strictEqual(afterRace.kycStatus, "not_submitted");
    assert.strictEqual(afterRace.documents[0].status, "pending");

    // Live concurrent HTTP race between DELETE /api/admin/users/:id and PUT /api/admin/farmers/:id/verify
    const httpRaceFarmer = await User.create({
      name: "HTTP Race Legacy Farmer",
      email: `e6a_http_race_${Date.now()}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      deletionStatus: "active",
      isActive: true,
    });

    const [deleteHttpRes, verifyHttpRes] = await Promise.all([
      fetch(`${baseUrl}/api/admin/users/${httpRaceFarmer._id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${admin1Token}` },
      }),
      fetch(`${baseUrl}/api/admin/farmers/${httpRaceFarmer._id}/verify`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${admin2Token}` },
      }),
    ]);

    assert.strictEqual(deleteHttpRes.status, 200);
    assert.ok([200, 404, 409].includes(verifyHttpRes.status));
    const survivingDeletingVerified = await User.findOne({
      _id: httpRaceFarmer._id,
      deletionStatus: "deleting",
      isVerified: true,
    }).lean();
    assert.strictEqual(survivingDeletingVerified, null);
  });
});
