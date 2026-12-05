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
import KycCleanupTask from "../models/KycCleanupTask.js";
import { recoverPendingKycCleanupTasks } from "../controllers/adminKycController.js";
import farmerRoutes from "../routes/farmerRoutes.js";
import mongoSanitize from "../middleware/mongoSanitize.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import { validateKycStorageEnv } from "../config/validateEnv.js";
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
  return base.replace(/\/([^/?]+)(\?.*)?$/, "/terrafresh_kyc_e3b_test$2");
};

// Minimal authentic binary headers matching real magic bytes recognized by `file-type`
const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const VALID_PDF_BUFFER = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "latin1"
);

const buildMultipartBody = ({
  fileBuffer,
  filename = "id-proof.pdf",
  mimeType = "application/pdf",
  fieldName = "document",
  fields = {},
} = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  if (fileBuffer) {
    form.append(fieldName, new Blob([fileBuffer], { type: mimeType }), filename);
  }
  return form;
};

describe("PHASE 8C STEP 4D-E3-B: Simple Farmer KYC Backend (Mocked S3 + Real Express/Multer/MongoDB)", () => {
  let httpServer;
  let baseUrl;
  let farmerA, farmerB, verifiedLegacyFarmer, consumerUser, adminUser;
  let farmerAToken, farmerBToken, verifiedLegacyToken, consumerToken, adminToken;
  let s3Calls;

  before(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(buildTestDbUri());
    await KycApplication.createIndexes();

    const app = express();
    app.use(express.json());
    app.use(mongoSanitize());
    app.use("/api/farmer", farmerRoutes);
    app.use(notFound);
    app.use(errorHandler);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    farmerA = await User.create({
      name: "KYC Farmer A",
      email: "kyc_a@test.com",
      password: hashedPassword,
      phone: "+91 98765 11111",
      role: "farmer",
      isVerified: false,
      isActive: true,
      farmName: "Alpha Agro",
    });
    farmerB = await User.create({
      name: "KYC Farmer B",
      email: "kyc_b@test.com",
      password: hashedPassword,
      phone: "+91 98765 22222",
      role: "farmer",
      isVerified: false,
      isActive: true,
      farmName: "Beta Greens",
    });
    verifiedLegacyFarmer = await User.create({
      name: "Legacy Verified KYC Farmer",
      email: "kyc_legacy_v@test.com",
      password: hashedPassword,
      phone: "+91 98765 33333",
      role: "farmer",
      isVerified: true,
      isActive: true,
      documents: [
        {
          docType: "Aadhar",
          url: "https://example.com/legacy.pdf",
          status: "valid",
          idNumber: "XXXX-XXXX-4444",
        },
      ],
    });
    consumerUser = await User.create({
      name: "KYC Consumer",
      email: "kyc_c@test.com",
      password: hashedPassword,
      role: "consumer",
      isVerified: true,
      isActive: true,
    });
    adminUser = await User.create({
      name: "KYC Admin",
      email: "kyc_admin@test.com",
      password: hashedPassword,
      role: "admin",
      isVerified: true,
      isActive: true,
    });

    farmerAToken = jwt.sign({ id: farmerA._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    farmerBToken = jwt.sign({ id: farmerB._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    verifiedLegacyToken = jwt.sign(
      { id: verifiedLegacyFarmer._id, role: "farmer" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
    consumerToken = jwt.sign({ id: consumerUser._id, role: "consumer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    adminToken = jwt.sign({ id: adminUser._id, role: "admin" }, JWT_SECRET, {
      expiresIn: "1h",
    });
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

  test("1. Unauthenticated upload/status/access requests return 401", async () => {
    const form = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER });
    const postRes = await fetch(`${baseUrl}/api/farmer/kyc`, { method: "POST", body: form });
    assert.strictEqual(postRes.status, 401);

    const getRes = await fetch(`${baseUrl}/api/farmer/kyc`);
    assert.strictEqual(getRes.status, 401);

    const accessRes = await fetch(
      `${baseUrl}/api/farmer/kyc/documents/${new mongoose.Types.ObjectId()}/access`
    );
    assert.strictEqual(accessRes.status, 401);
  });

  test("2. Consumer upload and status requests return 403", async () => {
    const form = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER });
    const postRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${consumerToken}` },
      body: form,
    });
    assert.strictEqual(postRes.status, 403);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    const getRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(getRes.status, 403);
  });

  test("3. Valid farmer upload succeeds, updates User.kycStatus, and GET returns status without storageKey", async () => {
    // Initially not_submitted
    const initialGet = await fetch(`${baseUrl}/api/farmer/kyc`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(initialGet.status, 200);
    const initialJson = await initialGet.json();
    assert.strictEqual(initialJson.status, "not_submitted");
    assert.strictEqual(initialJson.application, null);

    // Valid PNG upload + masked PAN
    const form = buildMultipartBody({
      fileBuffer: VALID_PNG_BUFFER,
      filename: "../evil/../../aadhar-front.png",
      mimeType: "image/png",
      fields: {
        docType: "identity_proof",
        panMasked: "abcde****f",
      },
    });
    const postRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerAToken}` },
      body: form,
    });
    assert.strictEqual(postRes.status, 201);
    const postJson = await postRes.json();

    assert.strictEqual(postJson.kycStatus, "pending_review");
    assert.strictEqual(postJson.isVerified, false);
    assert.strictEqual(postJson.application.status, "pending_review");
    assert.strictEqual(postJson.application.applicantDetails.panMasked, "ABCDE****F");
    assert.strictEqual(postJson.application.documents.length, 1);
    assert.strictEqual(postJson.application.documents[0].mimeType, "image/png");
    assert.strictEqual(postJson.application.documents[0].originalName, "aadhar-front.png");
    // 12. Private metadata must never appear in API response
    assert.strictEqual(postJson.application.documents[0].storageKey, undefined);
    assert.strictEqual(postJson.application.documents[0].url, undefined);

    assert.strictEqual(s3Calls.uploaded.length, 1);
    assert.match(s3Calls.uploaded[0].key, /^kyc\/[a-f0-9]{24}\/[0-9a-f-]+\.png$/i);

    const dbUser = await User.findById(farmerA._id).lean();
    assert.strictEqual(dbUser.kycStatus, "pending_review");
    assert.strictEqual(dbUser.isVerified, false);

    // GET status now returns safe metadata only
    const afterGet = await fetch(`${baseUrl}/api/farmer/kyc`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(afterGet.status, 200);
    const afterJson = await afterGet.json();
    assert.strictEqual(afterJson.status, "pending_review");
    assert.strictEqual(afterJson.application.documents[0].storageKey, undefined);
    assert.strictEqual(afterJson.application.reviewedBy, undefined);
  });

  test("4 & 5. Invalid file types and fake PDFs with forged extension/MIME are rejected without S3 upload", async () => {
    const spoofedPayloads = [
      {
        name: "script.svg",
        mime: "image/svg+xml",
        buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      },
      {
        name: "fake-aadhar.pdf",
        mime: "application/pdf",
        buf: Buffer.from("THIS IS NOT A REAL PDF FILE, JUST TEXT SPOOFING EXTENSION"),
      },
      {
        name: "malware.pdf",
        mime: "application/pdf",
        buf: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), // MZ PE executable header
      },
    ];

    for (const item of spoofedPayloads) {
      const form = buildMultipartBody({
        fileBuffer: item.buf,
        filename: item.name,
        mimeType: item.mime,
      });
      const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${farmerBToken}` },
        body: form,
      });
      assert.strictEqual(res.status, 400, `Spoofed payload ${item.name} must return 400`);
      assert.strictEqual(s3Calls.uploaded.length, 0, "Invalid files must never hit S3");
    }
  });

  test("6. Oversized upload (> 5 MB) is rejected cleanly without touching S3", async () => {
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1024, 0x41);
    const form = buildMultipartBody({
      fileBuffer: oversized,
      filename: "huge.pdf",
      mimeType: "application/pdf",
    });

    const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerBToken}` },
      body: form,
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(s3Calls.uploaded.length, 0);
  });

  test("7. Duplicate pending or verified submission and client-supplied storageKey tampering are rejected", async () => {
    // Client-supplied storageKey or raw aadhaarNumber must be rejected 400
    const tamperForm = buildMultipartBody({
      fileBuffer: VALID_PDF_BUFFER,
      fields: {
        storageKey: "kyc/attacker/overwrite.pdf",
      },
    });
    const tamperRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerBToken}` },
      body: tamperForm,
    });
    assert.strictEqual(tamperRes.status, 400);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    // Farmer A already has pending_review from test 3 -> duplicate POST must return 409
    const dupForm = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER });
    const dupRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerAToken}` },
      body: dupForm,
    });
    assert.strictEqual(dupRes.status, 409);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    // Already verified legacy farmer cannot submit duplicate KYC and preserves legacy User.documents
    const verForm = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER });
    const verRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedLegacyToken}` },
      body: verForm,
    });
    assert.strictEqual(verRes.status, 409);
    const legacyDb = await User.findById(verifiedLegacyFarmer._id).lean();
    assert.strictEqual(legacyDb.documents.length, 1);
    assert.strictEqual(legacyDb.documents[0].url, "https://example.com/legacy.pdf");
  });

  test("8 & 9. Farmer owns document access via short-lived signed URL; cross-farmer and missing docs return 404", async () => {
    const farmerAApp = await KycApplication.findOne({ farmer: farmerA._id }).lean();
    const docIdA = farmerAApp.documents[0]._id.toString();

    // Owner access returns short-lived signed URL (~90s) + no-store header, never leaking storageKey
    const ownerRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${docIdA}/access`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(ownerRes.status, 200);
    assert.strictEqual(ownerRes.headers.get("cache-control"), "no-store");
    const ownerJson = await ownerRes.json();
    assert.ok(ownerJson.url.includes("X-Amz-Expires=90"));
    assert.strictEqual(ownerJson.expiresInSeconds, 90);
    assert.strictEqual(ownerJson.storageKey, undefined);
    assert.strictEqual(s3Calls.signed.length, 1);

    // Cross-farmer access: Farmer B attempts to access Farmer A's docId -> 404, zero S3 call
    const crossRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${docIdA}/access`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    assert.strictEqual(crossRes.status, 404);
    assert.strictEqual(s3Calls.signed.length, 1, "Cross-farmer request must never sign S3 URL");

    // Non-existent docId -> 404; invalid ObjectId -> 400
    const missingRes = await fetch(
      `${baseUrl}/api/farmer/kyc/documents/${new mongoose.Types.ObjectId()}/access`,
      { headers: { Authorization: `Bearer ${farmerAToken}` } }
    );
    assert.strictEqual(missingRes.status, 404);

    const invalidIdRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/not-an-id/access`, {
      headers: { Authorization: `Bearer ${farmerAToken}` },
    });
    assert.strictEqual(invalidIdRes.status, 400);
  });

  test("10. Storage upload failure does NOT create a KycApplication or mutate User.kycStatus", async () => {
    setKycStorageAdapterForTests({
      uploadPrivateObject: async () => {
        throw new Error("Simulated S3 Outage");
      },
      createPresignedDownloadUrl: async () => {
        throw new Error("Unexpected sign call");
      },
      deletePrivateObject: async () => {},
    });

    const form = buildMultipartBody({
      fileBuffer: VALID_PDF_BUFFER,
      filename: "land-record.pdf",
      mimeType: "application/pdf",
      fields: { docType: "land_record" },
    });
    const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerBToken}` },
      body: form,
    });
    assert.strictEqual(res.status, 502);

    const appB = await KycApplication.findOne({ farmer: farmerB._id }).lean();
    assert.strictEqual(appB, null, "No KycApplication may exist if S3 upload failed");
    const userB = await User.findById(farmerB._id).lean();
    assert.strictEqual(userB.kycStatus, "not_submitted");
  });

  test("11. Database write failure triggers best-effort S3 object deletion and restores consistency", async () => {
    const origCreate = KycApplication.create.bind(KycApplication);
    KycApplication.create = async () => {
      throw new Error("Simulated MongoDB write outage");
    };

    try {
      const form = buildMultipartBody({
        fileBuffer: VALID_PDF_BUFFER,
        filename: "rollback.pdf",
        mimeType: "application/pdf",
      });
      const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${farmerBToken}` },
        body: form,
      });
      assert.strictEqual(res.status, 500);
      assert.strictEqual(s3Calls.uploaded.length, 1);
      assert.strictEqual(s3Calls.deleted.length, 1, "Failed DB save MUST attempt S3 delete cleanup");
      assert.strictEqual(s3Calls.deleted[0].key, s3Calls.uploaded[0].key);
    } finally {
      KycApplication.create = origCreate;
    }

    // Even if S3 cleanup itself fails after DB failure, controller handles it safely without leaking secrets
    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        s3Calls.uploaded.push({ key });
        return { key };
      },
      deletePrivateObject: async () => {
        throw new Error("Simulated S3 delete failure");
      },
      createPresignedDownloadUrl: async () => ({ url: "unused", expiresInSeconds: 90 }),
    });

    const origUpdateOne = User.updateOne.bind(User);
    User.updateOne = async () => {
      throw new Error("Simulated User update failure");
    };
    try {
      const form = buildMultipartBody({
        fileBuffer: VALID_PDF_BUFFER,
        filename: "orphan-log.pdf",
        mimeType: "application/pdf",
      });
      const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${farmerBToken}` },
        body: form,
      });
      assert.strictEqual(res.status, 500);
      // Standalone compensation rolled back the partially inserted KycApplication
      const leftoverApp = await KycApplication.findOne({ farmer: farmerB._id }).lean();
      assert.strictEqual(leftoverApp, null);
    } finally {
      User.updateOne = origUpdateOne;
    }
  });

  test("12. Env validation validates ap-south-1 region, region-only partial config, and required AWS keys cleanly", () => {
    const prev = { ...process.env };
    try {
      // Zero KYC vars -> ok when requireConfigured is false
      delete process.env.KYC_STORAGE_BUCKET;
      delete process.env.KYC_STORAGE_REGION;
      delete process.env.KYC_STORAGE_ACCESS_KEY_ID;
      delete process.env.KYC_STORAGE_SECRET_ACCESS_KEY;
      assert.deepStrictEqual(validateKycStorageEnv({ requireConfigured: false }), []);

      // Region-only invalid config MUST fail validation (never silently accepted)
      process.env.KYC_STORAGE_REGION = "us-east-1";
      const regionOnlyInvalidErrs = validateKycStorageEnv({ requireConfigured: false });
      assert.ok(regionOnlyInvalidErrs.some((e) => e.includes("ap-south-1")));
      assert.ok(regionOnlyInvalidErrs.some((e) => e.includes("KYC_STORAGE_BUCKET")));

      // Region-only partial config even with ap-south-1 MUST fail when incomplete
      process.env.KYC_STORAGE_REGION = "ap-south-1";
      const regionOnlyPartialErrs = validateKycStorageEnv({ requireConfigured: false });
      assert.ok(regionOnlyPartialErrs.some((e) => e.includes("KYC_STORAGE_BUCKET")));
      assert.ok(regionOnlyPartialErrs.some((e) => e.includes("KYC_STORAGE_ACCESS_KEY_ID")));

      process.env.KYC_STORAGE_BUCKET = "my-private-kyc";
      process.env.KYC_STORAGE_REGION = "us-east-1";
      process.env.KYC_STORAGE_ACCESS_KEY_ID = "";
      process.env.KYC_STORAGE_SECRET_ACCESS_KEY = "";

      const errs = validateKycStorageEnv({ requireConfigured: true });
      assert.ok(errs.some((e) => e.includes("ap-south-1")));
      assert.ok(errs.some((e) => e.includes("KYC_STORAGE_ACCESS_KEY_ID")));
      assert.ok(errs.some((e) => e.includes("KYC_STORAGE_SECRET_ACCESS_KEY")));

      process.env.KYC_STORAGE_REGION = "ap-south-1";
      process.env.KYC_STORAGE_ACCESS_KEY_ID = "AKIAEXAMPLE";
      process.env.KYC_STORAGE_SECRET_ACCESS_KEY = "secret-example";
      assert.deepStrictEqual(validateKycStorageEnv({ requireConfigured: true }), []);
    } finally {
      process.env = prev;
    }
  });

  test("13. Rejected farmer resubmission preserves old rejected metadata, deletes S3 object, and blocks old doc access", async () => {
    // Minimal authentic JPEG (SOI + APP0 JFIF + EOI)
    const VALID_JPEG_BUFFER = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
      0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
      0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
    ]);

    const initialRejectedAt = new Date(Date.now() - 60_000);
    await KycApplication.create({
      farmer: farmerB._id,
      status: "rejected",
      rejectionReason: "Blurry document",
      reviewedAt: initialRejectedAt,
      applicantDetails: { fullName: "KYC Farmer B", phone: "+91 98765 22222" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: "kyc/old-rejected/blurry-doc.pdf",
          originalName: "blurry.pdf",
          mimeType: "application/pdf",
          sizeBytes: 2048,
          status: "rejected",
          uploadedAt: initialRejectedAt,
        },
      ],
      decisionHistory: [
        {
          decision: "rejected",
          reason: "Blurry document",
          reviewedAt: initialRejectedAt,
        },
      ],
    });
    await User.updateOne({ _id: farmerB._id }, { $set: { kycStatus: "rejected", isVerified: false } });

    const form = buildMultipartBody({
      fileBuffer: VALID_JPEG_BUFFER,
      filename: "clear-id.jpg",
      mimeType: "image/jpeg",
      fields: { docType: "pan_card", panMasked: "ZYXWV****A" },
    });

    const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerBToken}` },
      body: form,
    });
    assert.strictEqual(res.status, 200);
    const json = await res.json();
    assert.strictEqual(json.kycStatus, "pending_review");
    assert.strictEqual(json.application.status, "pending_review");
    assert.strictEqual(json.application.rejectionReason, "");
    assert.strictEqual(json.application.documents.length, 2);

    // Latest active submission at index 0
    const activeDoc = json.application.documents[0];
    assert.strictEqual(activeDoc.mimeType, "image/jpeg");
    assert.strictEqual(activeDoc.isActive, true);
    assert.strictEqual(activeDoc.status, "pending");
    assert.strictEqual(activeDoc.storageDeleted, false);
    assert.strictEqual(activeDoc.storageKey, undefined);

    // Historical rejected document preserved with superseded flags and cleared storage ref
    const oldDoc = json.application.documents[1];
    assert.strictEqual(oldDoc.docType, "identity_proof");
    assert.strictEqual(oldDoc.originalName, "blurry.pdf");
    assert.strictEqual(oldDoc.mimeType, "application/pdf");
    assert.strictEqual(oldDoc.sizeBytes, 2048);
    assert.strictEqual(oldDoc.status, "rejected");
    assert.strictEqual(oldDoc.isActive, false);
    assert.strictEqual(oldDoc.storageDeleted, true);
    assert.ok(oldDoc.supersededAt);
    assert.strictEqual(oldDoc.storageKey, undefined);

    // Decision history preserved in chronological order
    assert.strictEqual(json.application.decisionHistory.length, 2);
    assert.strictEqual(json.application.decisionHistory[0].decision, "rejected");
    assert.strictEqual(json.application.decisionHistory[1].decision, "pending_review");

    // Superseded rejected key deleted in S3 and cleared in DB
    assert.strictEqual(s3Calls.deleted.length, 1);
    assert.strictEqual(s3Calls.deleted[0].key, "kyc/old-rejected/blurry-doc.pdf");

    const dbApp = await KycApplication.findOne({ farmer: farmerB._id }).lean();
    assert.strictEqual(dbApp.documents.length, 2);
    assert.strictEqual(dbApp.documents[1].storageDeleted, true);
    assert.strictEqual(dbApp.documents[1].storageKey, "");
    assert.strictEqual(dbApp.documents[1].isActive, false);
    assert.strictEqual(dbApp.documents[1].status, "rejected");

    // Old superseded/deleted document access MUST be rejected without calling S3 sign
    const oldAccessRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${oldDoc._id}/access`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    assert.strictEqual(oldAccessRes.status, 404);
    assert.strictEqual(s3Calls.signed.length, 0);

    // New active document access succeeds
    const newAccessRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${activeDoc._id}/access`, {
      headers: { Authorization: `Bearer ${farmerBToken}` },
    });
    assert.strictEqual(newAccessRes.status, 200);
    assert.strictEqual(s3Calls.signed.length, 1);
  });

  test("14. Two simultaneous first-time submissions allow only one application and clean up the losing S3 upload", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const concurrentFarmer = await User.create({
      name: "Concurrent KYC Farmer",
      email: `kyc_concurrent_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 55555",
      role: "farmer",
      isVerified: false,
      isActive: true,
    });
    const concurrentToken = jwt.sign({ id: concurrentFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    // Deterministically force both concurrent HTTP requests through S3 upload before DB commit
    let arrivalCount = 0;
    let releaseBarrier;
    const barrierPromise = new Promise((resolve) => {
      releaseBarrier = resolve;
    });
    const safetyTimer = setTimeout(() => releaseBarrier(), 2000);

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key, body, contentType }) => {
        s3Calls.uploaded.push({ key, size: body.length, contentType });
        arrivalCount += 1;
        if (arrivalCount >= 2) {
          releaseBarrier();
        }
        await barrierPromise;
        return { key };
      },
      createPresignedDownloadUrl: async ({ key }) => ({
        url: `https://mock-s3/${key}`,
        expiresInSeconds: 90,
      }),
      deletePrivateObject: async ({ key }) => {
        s3Calls.deleted.push({ key });
      },
    });

    try {
      const form1 = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER, filename: "race1.pdf" });
      const form2 = buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER, filename: "race2.pdf" });

      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/api/farmer/kyc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${concurrentToken}` },
          body: form1,
        }),
        fetch(`${baseUrl}/api/farmer/kyc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${concurrentToken}` },
          body: form2,
        }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [201, 409]);
      assert.strictEqual(s3Calls.uploaded.length, 2);
      assert.strictEqual(s3Calls.deleted.length, 1, "Losing concurrent S3 upload must be cleaned up");

      const apps = await KycApplication.find({ farmer: concurrentFarmer._id }).lean();
      assert.strictEqual(apps.length, 1);
      assert.notStrictEqual(s3Calls.deleted[0].key, apps[0].documents[0].storageKey);
    } finally {
      clearTimeout(safetyTimer);
    }
  });

  test("15. Admin access to farmer KYC submission, status, and document-access endpoints returns 403", async () => {
    const farmerAApp = await KycApplication.findOne({ farmer: farmerA._id }).lean();
    const docIdA = farmerAApp.documents[0]._id.toString();

    const postRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
    });
    assert.strictEqual(postRes.status, 403);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    const getRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(getRes.status, 403);

    const accessRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${docIdA}/access`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(accessRes.status, 403);

    const consumerAccessRes = await fetch(`${baseUrl}/api/farmer/kyc/documents/${docIdA}/access`, {
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(consumerAccessRes.status, 403);
    assert.strictEqual(s3Calls.signed.length, 0);
  });

  test("16. Multipart field limits reject oversized/excess fields cleanly and submission rate limit returns 429 after 10 attempts", async () => {
    // Field count > 20 rejected 400 before hitting S3
    const manyFields = {};
    for (let i = 0; i < 21; i += 1) {
      manyFields[`extra_${i}`] = "val";
    }
    const tooManyFieldsRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerAToken}` },
      body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER, fields: manyFields }),
    });
    assert.strictEqual(tooManyFieldsRes.status, 400);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    // Single field > 16 KB rejected 400 before hitting S3
    const hugeFieldRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerAToken}` },
      body: buildMultipartBody({
        fileBuffer: VALID_PDF_BUFFER,
        fields: { farmName: "A".repeat(17 * 1024) },
      }),
    });
    assert.strictEqual(hugeFieldRes.status, 400);
    assert.strictEqual(s3Calls.uploaded.length, 0);

    // Rate limit test: 10 allowed attempts, 11th returns 429 with Retry-After
    resetAllRateLimiters();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${verifiedLegacyToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
      });
      assert.strictEqual(res.status, 409, `Attempt ${attempt} should pass rate limiter cleanly`);
    }

    const throttledRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedLegacyToken}` },
      body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
    });
    assert.strictEqual(throttledRes.status, 429);
    assert.ok(throttledRes.headers.get("retry-after"));
    assert.strictEqual(s3Calls.uploaded.length, 0);
  });

  test("17. Resubmission failure when User update fails restores rejected state cleanly and remains recoverable", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const resubFarmer = await User.create({
      name: "Resubmit Failure Farmer",
      email: `kyc_resub_fail_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 77777",
      role: "farmer",
      isVerified: false,
      kycStatus: "rejected",
      isActive: true,
    });
    const resubToken = jwt.sign({ id: resubFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    const oldStorageKey = `kyc/${resubFarmer._id.toString()}/old-rejected.pdf`;
    await KycApplication.create({
      farmer: resubFarmer._id,
      status: "rejected",
      rejectionReason: "Blurry scan",
      applicantDetails: { fullName: "Resubmit Failure Farmer", phone: "+91 98765 77777" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: oldStorageKey,
          originalName: "old-scan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1500,
          status: "rejected",
        },
      ],
      decisionHistory: [{ decision: "rejected", reason: "Blurry scan" }],
    });

    const origUpdateOne = User.updateOne.bind(User);

    // Case A: User.updateOne throws during resubmission
    User.updateOne = async () => {
      throw new Error("Simulated resubmission User sync outage");
    };
    try {
      const failRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${resubToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER, filename: "retry1.pdf" }),
      });
      assert.strictEqual(failRes.status, 500);
      assert.strictEqual(s3Calls.uploaded.length, 1);
      assert.strictEqual(s3Calls.deleted.length, 1);
      assert.strictEqual(s3Calls.deleted[0].key, s3Calls.uploaded[0].key);
      assert.notStrictEqual(s3Calls.deleted[0].key, oldStorageKey);
    } finally {
      User.updateOne = origUpdateOne;
    }

    // State restored cleanly after Case A
    const restoredAppA = await KycApplication.findOne({ farmer: resubFarmer._id }).lean();
    assert.strictEqual(restoredAppA.status, "rejected");
    assert.strictEqual(restoredAppA.rejectionReason, "Blurry scan");
    assert.strictEqual(restoredAppA.documents.length, 1);
    assert.strictEqual(restoredAppA.documents[0].storageKey, oldStorageKey);
    assert.strictEqual(restoredAppA.decisionHistory.length, 1);

    // Case B: User.updateOne matches 0 users -> treated as failure + compensated
    s3Calls = { uploaded: [], signed: [], deleted: [] };
    User.updateOne = async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 });
    try {
      const zeroMatchRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${resubToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER, filename: "retry2.pdf" }),
      });
      assert.strictEqual(zeroMatchRes.status, 500);
      assert.strictEqual(s3Calls.uploaded.length, 1);
      assert.strictEqual(s3Calls.deleted.length, 1);
      assert.strictEqual(s3Calls.deleted[0].key, s3Calls.uploaded[0].key);
    } finally {
      User.updateOne = origUpdateOne;
    }

    // Recovery: legitimate retry succeeds cleanly and supersedes old object
    s3Calls = { uploaded: [], signed: [], deleted: [] };
    const recoveryRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${resubToken}` },
      body: buildMultipartBody({ fileBuffer: VALID_PNG_BUFFER, filename: "clear-scan.png", mimeType: "image/png" }),
    });
    assert.strictEqual(recoveryRes.status, 200);
    const recoveryJson = await recoveryRes.json();
    assert.strictEqual(recoveryJson.kycStatus, "pending_review");
    assert.strictEqual(recoveryJson.application.documents.length, 2);
    assert.strictEqual(recoveryJson.application.documents[0].isActive, true);
    assert.strictEqual(recoveryJson.application.documents[1].isActive, false);
    assert.strictEqual(recoveryJson.application.documents[1].storageDeleted, true);
    assert.deepStrictEqual(
      s3Calls.deleted.map((d) => d.key),
      [oldStorageKey]
    );
  });

  test("18. [E6A Finding 2] Cleanup and compensation logs sanitize sensitive error values while preserving error classification and cleanup behavior", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const secretUrl =
      "https://private-kyc-bucket.s3.ap-south-1.amazonaws.com/kyc/123/secret-doc.pdf?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE&X-Amz-Signature=deadbeefsecret";
    const secretHeaders = "Authorization: Bearer super-secret-jwt-token Cookie: sid=session999";
    const secretPan = "ABCDE1234F";
    const secretDocBody = "DOC_RAW_CONTENT_PASSPORT_MRZ_SECRET";
    const secretKey = "kyc/507f1f77bcf86cd799439011/secret-doc.pdf";
    const rawSensitiveMessage = `Failure ${secretUrl} ${secretHeaders} PAN=${secretPan} key=${secretKey} body=${secretDocBody}`;

    const assertNoSensitiveLeaks = (text) => {
      for (const forbidden of [
        secretUrl,
        "s3.ap-south-1.amazonaws.com",
        "AKIAIOSFODNN7EXAMPLE",
        "X-Amz-Credential",
        "X-Amz-Signature",
        "deadbeefsecret",
        "super-secret-jwt-token",
        "session999",
        secretPan,
        secretDocBody,
        "secret-doc.pdf",
      ]) {
        assert.strictEqual(
          text.includes(forbidden),
          false,
          `Emitted log/error unexpectedly contained sensitive value: ${forbidden}`
        );
      }
    };

    // Case A: Compensating orphan S3 delete failure logs safe classification & persists durable KycCleanupTask
    const orphanFarmer = await User.create({
      name: "Sanitize Orphan Farmer",
      email: `kyc_log_orphan_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 88881",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const orphanToken = jwt.sign({ id: orphanFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        s3Calls.uploaded.push({ key });
        return { key, bucket: "mock-private-bucket", region: "ap-south-1" };
      },
      createPresignedDownloadUrl: async ({ key }) => ({ url: `https://signed.example/${key}`, expiresInSeconds: 90 }),
      deletePrivateObject: async () => {
        const err = new Error(rawSensitiveMessage);
        err.name = "S3ServiceException";
        err.code = "AccessDenied";
        err.$metadata = { httpStatusCode: 403 };
        throw err;
      },
    });

    const origErrCreate = KycApplication.create.bind(KycApplication);
    const origConsoleError = console.error;
    const capturedLogsA = [];
    KycApplication.create = async () => {
      const dbErr = new Error(rawSensitiveMessage);
      dbErr.name = "MongoServerError";
      dbErr.code = "WriteFailed";
      throw dbErr;
    };
    console.error = (...args) => capturedLogsA.push(args);

    try {
      const failRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orphanToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
      });
      assert.strictEqual(failRes.status, 500);
    } finally {
      console.error = origConsoleError;
      KycApplication.create = origErrCreate;
    }

    const joinedLogsA = JSON.stringify(capturedLogsA);
    assertNoSensitiveLeaks(joinedLogsA);
    const orphanLog = capturedLogsA.find(
      (args) => args[0] === "KYC_ORPHAN_CLEANUP_FAILED:"
    );
    assert.ok(orphanLog);
    assert.strictEqual(orphanLog[1].errorName, "S3ServiceException");
    assert.strictEqual(orphanLog[1].errorCode, "AccessDenied");
    assert.strictEqual(orphanLog[1].httpStatus, 403);

    const persistedTask = await KycCleanupTask.findOne({
      farmerId: orphanFarmer._id,
      scope: "orphaned_upload",
    }).lean();
    assert.ok(persistedTask);
    assert.strictEqual(persistedTask.status, "failed");
    assert.strictEqual(persistedTask.documents[0].storageKey, s3Calls.uploaded[0].key);
    assertNoSensitiveLeaks(JSON.stringify(persistedTask));

    // Case B: Superseded rejected S3 cleanup failure on resubmission preserves resubmission & redacts logs
    const resubFarmer = await User.create({
      name: "Sanitize Resub Farmer",
      email: `kyc_log_resub_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 88882",
      role: "farmer",
      isVerified: false,
      kycStatus: "rejected",
      isActive: true,
    });
    const resubToken = jwt.sign({ id: resubFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    await KycApplication.create({
      farmer: resubFarmer._id,
      status: "rejected",
      rejectionReason: "Re-upload needed",
      applicantDetails: { fullName: "Sanitize Resub Farmer", phone: "+91 98765 88882" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: secretKey,
          originalName: "old.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1200,
          status: "rejected",
        },
      ],
      decisionHistory: [{ decision: "rejected", reason: "Re-upload needed" }],
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        s3Calls.uploaded.push({ key });
        return { key, bucket: "mock-private-bucket", region: "ap-south-1" };
      },
      createPresignedDownloadUrl: async ({ key }) => ({ url: `https://signed.example/${key}`, expiresInSeconds: 90 }),
      deletePrivateObject: async () => {
        const err = new Error(rawSensitiveMessage);
        err.name = "S3ServiceException";
        err.code = "ServiceUnavailable";
        err.$metadata = { httpStatusCode: 503 };
        throw err;
      },
    });

    const capturedLogsB = [];
    console.error = (...args) => capturedLogsB.push(args);
    let resubOkRes;
    try {
      resubOkRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${resubToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PNG_BUFFER, filename: "new.png", mimeType: "image/png" }),
      });
    } finally {
      console.error = origConsoleError;
    }

    assert.strictEqual(resubOkRes.status, 200);
    const updatedResubApp = await KycApplication.findOne({ farmer: resubFarmer._id }).lean();
    assert.strictEqual(updatedResubApp.documents[1].storageKey, secretKey);
    assert.strictEqual(updatedResubApp.documents[1].storageDeleted, false);

    assertNoSensitiveLeaks(JSON.stringify(capturedLogsB));
    const supersededLog = capturedLogsB.find(
      (args) => args[0] === "KYC_SUPERSEDED_OBJECT_DELETE_FAILED:"
    );
    assert.ok(supersededLog);
    assert.strictEqual(supersededLog[1].errorName, "S3ServiceException");
    assert.strictEqual(supersededLog[1].errorCode, "ServiceUnavailable");
    assert.strictEqual(supersededLog[1].httpStatus, 503);

    // Case C: Standalone DB compensation failure sanitizes log without swallowing sync error
    const compFarmer = await User.create({
      name: "Sanitize Comp Farmer",
      email: `kyc_log_comp_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 88883",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const compToken = jwt.sign({ id: compFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => ({ key, bucket: "mock-private-bucket", region: "ap-south-1" }),
      createPresignedDownloadUrl: async ({ key }) => ({ url: `https://signed.example/${key}`, expiresInSeconds: 90 }),
      deletePrivateObject: async ({ key }) => {
        s3Calls.deleted.push({ key });
      },
    });

    const origUpdateOne = User.updateOne.bind(User);
    const origDeleteOne = KycApplication.deleteOne.bind(KycApplication);
    const capturedLogsC = [];
    User.updateOne = async () => {
      const syncErr = new Error(rawSensitiveMessage);
      syncErr.name = "MongoNetworkError";
      syncErr.code = "ETIMEDOUT";
      throw syncErr;
    };
    KycApplication.deleteOne = async () => {
      const compErr = new Error(rawSensitiveMessage);
      compErr.name = "MongoServerError";
      compErr.code = "CompensationFailed";
      throw compErr;
    };
    console.error = (...args) => capturedLogsC.push(args);

    try {
      const compFailRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${compToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
      });
      assert.strictEqual(compFailRes.status, 500);
    } finally {
      console.error = origConsoleError;
      User.updateOne = origUpdateOne;
      KycApplication.deleteOne = origDeleteOne;
      await KycApplication.deleteMany({ farmer: compFarmer._id });
    }

    assertNoSensitiveLeaks(JSON.stringify(capturedLogsC));
    const compLog = capturedLogsC.find(
      (args) => args[0] === "KYC_STANDALONE_COMPENSATION_FAILED:"
    );
    assert.ok(compLog);
    assert.strictEqual(compLog[1].operation, "delete_created_kyc_application");
    assert.strictEqual(compLog[1].errorName, "MongoServerError");
    assert.strictEqual(compLog[1].errorCode, "CompensationFailed");
  });

  test("19. [E6C] Precheck error sanitization, bounded statusCode logging, and unchanged worker cleanup recovery", async () => {
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const leakedUrl =
      "https://private-kyc.s3.ap-south-1.amazonaws.com/kyc/999/raw.pdf?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE&X-Amz-Signature=deadbeef987";
    const leakedCreds = "Authorization: Bearer jwt-secret-abc secretAccessKey=topsecret";
    const leakedPan = "ABCDE1234F";
    const rawPrecheckMsg = `Precheck failure ${leakedUrl} ${leakedCreds} PAN=${leakedPan}`;

    const precheckFarmer = await User.create({
      name: "E6C Precheck Farmer",
      email: `kyc_e6c_precheck_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 99991",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const precheckToken = jwt.sign({ id: precheckFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    const assertLogsClean = (entries, extraForbidden = []) => {
      const serialized = JSON.stringify(entries);
      for (const token of [
        leakedUrl,
        "s3.ap-south-1.amazonaws.com",
        "AKIAIOSFODNN7EXAMPLE",
        "deadbeef987",
        "jwt-secret-abc",
        "topsecret",
        leakedPan,
        ...extraForbidden,
      ]) {
        assert.strictEqual(
          serialized.includes(token),
          false,
          `Emitted logs unexpectedly leaked sensitive value: ${token}`
        );
      }
    };

    // 1. Precheck DB error strips sensitive message & unsafe statusCode while keeping HTTP 500
    const origFindById = User.findById.bind(User);
    const origConsoleError = console.error;
    const precheckLogs = [];
    let failPrecheckQuery = true;
    User.findById = function (id, ...args) {
      const query = origFindById(id, ...args);
      if (failPrecheckQuery && String(id) === precheckFarmer._id.toString()) {
        const origLean = query.lean.bind(query);
        query.lean = async () => {
          if (failPrecheckQuery) {
            failPrecheckQuery = false;
            const dbErr = new Error(rawPrecheckMsg);
            dbErr.name = "MongoNetworkError";
            dbErr.code = "ECONNRESET";
            dbErr.statusCode = "https://bad-status.example/leak";
            throw dbErr;
          }
          return origLean();
        };
      }
      return query;
    };
    console.error = (...args) => precheckLogs.push(args);

    try {
      const preRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${precheckToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
      });
      assert.strictEqual(preRes.status, 500);
    } finally {
      console.error = origConsoleError;
      User.findById = origFindById;
    }

    assertLogsClean(precheckLogs, ["bad-status.example"]);
    const precheckLog = precheckLogs.find((args) => args[0] === "KYC precheck DB error:");
    assert.ok(precheckLog);
    assert.strictEqual(precheckLog[1].errorName, "MongoNetworkError");
    assert.strictEqual(precheckLog[1].errorCode, "ECONNRESET");
    assert.strictEqual(precheckLog[1].httpStatus, undefined);

    // 2. Upload error bounds invalid statusCode (URL string, object, out-of-range) & keeps valid HTTP 503
    const invalidStatusCases = [
      {
        label: "url-string-status",
        statusCode: "https://status-leak.example/token=secret123",
        metadataStatus: 999,
        expectedHttp: 502,
        expectedLoggedStatus: 502,
        expectedHttpStatus: undefined,
        forbidden: ["status-leak.example", "secret123", "999"],
      },
      {
        label: "object-status",
        statusCode: { injected: "object-secret-xyz" },
        metadataStatus: 42,
        expectedHttp: 502,
        expectedLoggedStatus: 502,
        expectedHttpStatus: undefined,
        forbidden: ["object-secret-xyz", "injected"],
      },
      {
        label: "valid-503-status",
        statusCode: 503,
        metadataStatus: 503,
        expectedHttp: 503,
        expectedLoggedStatus: 503,
        expectedHttpStatus: 503,
        forbidden: [],
      },
    ];

    for (const tc of invalidStatusCases) {
      setKycStorageAdapterForTests({
        uploadPrivateObject: async () => {
          const uploadErr = new Error(rawPrecheckMsg);
          uploadErr.name = "S3ServiceException";
          uploadErr.code = "UploadRejected";
          uploadErr.statusCode = tc.statusCode;
          uploadErr.$metadata = { httpStatusCode: tc.metadataStatus };
          throw uploadErr;
        },
      });

      const caseLogs = [];
      console.error = (...args) => caseLogs.push(args);
      try {
        const res = await fetch(`${baseUrl}/api/farmer/kyc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${precheckToken}` },
          body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
        });
        assert.strictEqual(res.status, tc.expectedHttp, `Failed status for ${tc.label}`);
      } finally {
        console.error = origConsoleError;
      }

      assertLogsClean(caseLogs, tc.forbidden);
      const uploadLog = caseLogs.find((args) => args[0] === "KYC S3 upload failed:");
      assert.ok(uploadLog, `Missing upload log for ${tc.label}`);
      assert.strictEqual(uploadLog[1].statusCode, tc.expectedLoggedStatus);
      assert.strictEqual(uploadLog[1].httpStatus, tc.expectedHttpStatus);
    }

    // 3. Document access error bounds invalid out-of-range statusCode and preserves valid 503
    const validKeyFarmer = await User.create({
      name: "E6C DocAccess Farmer",
      email: `kyc_e6c_doc_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 99992",
      role: "farmer",
      isVerified: false,
      kycStatus: "pending_review",
      isActive: true,
    });
    const validKeyToken = jwt.sign({ id: validKeyFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const accessDocId = new mongoose.Types.ObjectId();
    await KycApplication.create({
      farmer: validKeyFarmer._id,
      status: "pending_review",
      applicantDetails: { fullName: "E6C DocAccess Farmer", phone: "+91 98765 99992" },
      documents: [
        {
          _id: accessDocId,
          docType: "identity_proof",
          storageKey: `kyc/${validKeyFarmer._id.toString()}/doc.pdf`,
          originalName: "doc.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          status: "pending",
          isActive: true,
        },
      ],
    });

    for (const docCase of [
      { statusCode: 42, expectedHttp: 500, expectedLogStatus: 500, expectedHttpStatus: undefined },
      { statusCode: 503, expectedHttp: 503, expectedLogStatus: 503, expectedHttpStatus: 503 },
    ]) {
      setKycStorageAdapterForTests({
        createPresignedDownloadUrl: async () => {
          const err = new Error(rawPrecheckMsg);
          err.name = "PresignError";
          err.code = "StorageSignError";
          err.statusCode = docCase.statusCode;
          throw err;
        },
      });
      const docLogs = [];
      console.error = (...args) => docLogs.push(args);
      try {
        const accessRes = await fetch(
          `${baseUrl}/api/farmer/kyc/documents/${accessDocId.toString()}/access`,
          { headers: { Authorization: `Bearer ${validKeyToken}` } }
        );
        assert.strictEqual(accessRes.status, docCase.expectedHttp);
      } finally {
        console.error = origConsoleError;
      }
      assertLogsClean(docLogs);
      const docLog = docLogs.find(
        (args) => args[0] === "Farmer KYC document access failed:"
      );
      assert.ok(docLog);
      assert.strictEqual(docLog[1].statusCode, docCase.expectedLogStatus);
      assert.strictEqual(docLog[1].httpStatus, docCase.expectedHttpStatus);
    }

    // 4. Orphan cleanup task keeps exact storageKey verbatim and background worker deletes it cleanly
    let uploadedOrphanKey = null;
    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        uploadedOrphanKey = key;
        return { key, bucket: "mock-private-bucket", region: "ap-south-1" };
      },
      deletePrivateObject: async () => {
        const s3Err = new Error(rawPrecheckMsg);
        s3Err.name = "S3ServiceException";
        s3Err.code = "SlowDown";
        s3Err.$metadata = { httpStatusCode: 503 };
        throw s3Err;
      },
    });

    const origCreate = KycApplication.create.bind(KycApplication);
    const workerTestLogs = [];
    KycApplication.create = async () => {
      throw new Error(rawPrecheckMsg);
    };
    console.error = (...args) => workerTestLogs.push(args);
    try {
      const failRes = await fetch(`${baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${precheckToken}` },
        body: buildMultipartBody({ fileBuffer: VALID_PDF_BUFFER }),
      });
      assert.strictEqual(failRes.status, 500);
    } finally {
      console.error = origConsoleError;
      KycApplication.create = origCreate;
    }

    assert.ok(uploadedOrphanKey);
    assertLogsClean(workerTestLogs, [uploadedOrphanKey]);
    const taskBeforeWorker = await KycCleanupTask.findOne({
      farmerId: precheckFarmer._id,
      scope: "orphaned_upload",
    }).lean();
    assert.ok(taskBeforeWorker);
    assert.strictEqual(taskBeforeWorker.status, "failed");
    assert.strictEqual(taskBeforeWorker.documents[0].storageKey, uploadedOrphanKey);

    const recoveredKeys = [];
    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        recoveredKeys.push(key);
      },
    });
    const sweepRes = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.ok(sweepRes.completed >= 1);
    assert.ok(recoveredKeys.includes(uploadedOrphanKey));

    const taskAfterWorker = await KycCleanupTask.findById(taskBeforeWorker._id).lean();
    assert.strictEqual(taskAfterWorker.status, "completed");
    assert.strictEqual(taskAfterWorker.documents[0].storageDeleted, true);
    assert.strictEqual(taskAfterWorker.documents[0].storageKey, "");
  });
});
