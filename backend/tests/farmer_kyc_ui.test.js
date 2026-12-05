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
import axios from "../../frontent/node_modules/axios/index.js";

import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";
import farmerRoutes from "../routes/farmerRoutes.js";
import mongoSanitize from "../middleware/mongoSanitize.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import { resetAllRateLimiters } from "../middleware/rateLimiter.js";
import {
  setKycStorageAdapterForTests,
  resetKycStorageAdapterForTests,
} from "../services/s3KycStorage.js";

import farmerService from "../../frontent/src/services/farmerService.js";
import {
  KYC_MAX_FILE_BYTES,
  validateKycFile,
  canCreateLocalImagePreview,
  revokePreviewUrlSafely,
  isTrustedKycDocumentUrl,
  closePopupSafely,
  preOpenKycDocumentTab,
  navigateOrFallbackKycDocumentTab,
  createInitialKycForm,
  validateKycSubmissionForm,
  buildKycSubmissionFormData,
  formatKycHttpError,
  resolveEffectiveKycState,
  buildKycStateFromSubmitResponse,
  executeKycSubmissionFlow,
  splitKycDocuments,
} from "../../frontent/src/utils/farmerKyc.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VERIFICATION_JSX_PATH = path.resolve(
  __dirname,
  "../../frontent/src/pages/farmer/Verification.jsx"
);

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

const buildTestDbUri = () => {
  const base =
    process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market";
  return base.replace(/\/([^/?]+)(\?.*)?$/, "/terrafresh_farmer_kyc_e3d_test$2");
};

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

describe("PHASE 8C STEP 4D-E3-D: Farmer KYC Upload & Resubmission UI Integration (Mocked S3 + Real Service/Backend)", () => {
  let httpServer;
  let baseUrl;
  let origAxiosDefaultsBase;
  let farmer1, legacyVerifiedFarmer, retryFarmer;
  let farmer1Token, legacyVerifiedToken, retryFarmerToken;
  let s3Calls;

  const rewriteFarmerUrlToTestPort = (url) =>
    url.replace("http://localhost:5000/api", baseUrl);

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
    app.use("/api/farmer", farmerRoutes);
    app.use(notFound);
    app.use(errorHandler);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}/api`;

    // Point Axios requests targeting default localhost:5000/api cleanly to ephemeral test server
    origAxiosDefaultsBase = axios.interceptors.request.use((config) => {
      if (typeof config.url === "string") {
        config.url = rewriteFarmerUrlToTestPort(config.url);
      }
      return config;
    });

    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    farmer1 = await User.create({
      name: "E3D Farmer One",
      email: "e3d_f1@test.com",
      password: hashedPassword,
      phone: "+91 98765 12345",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      farmName: "Deccan Terrace Plots",
      farmSizeAcres: 4.5,
      primaryCrops: ["Pomegranate", "Tomatoes"],
      farmAddress: {
        street: "Plot 4, Satara Road",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
      isActive: true,
    });

    legacyVerifiedFarmer = await User.create({
      name: "E3D Legacy Verified Farmer",
      email: "e3d_verified@test.com",
      password: hashedPassword,
      phone: "+91 98765 67890",
      role: "farmer",
      isVerified: true,
      kycStatus: "verified",
      farmName: "Heritage Orchard",
      isActive: true,
    });

    retryFarmer = await User.create({
      name: "E3D Retry Farmer",
      email: "e3d_retry@test.com",
      password: hashedPassword,
      phone: "+91 98765 55555",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      farmName: "Retry Valley",
      isActive: true,
    });

    farmer1Token = jwt.sign({ id: farmer1._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    legacyVerifiedToken = jwt.sign(
      { id: legacyVerifiedFarmer._id, role: "farmer" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
    retryFarmerToken = jwt.sign(
      { id: retryFarmer._id, role: "farmer" },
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
    if (origAxiosDefaultsBase !== undefined) {
      axios.interceptors.request.eject(origAxiosDefaultsBase);
    }
    resetKycStorageAdapterForTests();
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test("1. Initial not_submitted state resolves cleanly and pre-populates profile defaults", async () => {
    const [profile, kyc] = await Promise.all([
      farmerService.getMyProfile(farmer1Token),
      farmerService.getMyKycStatus(farmer1Token),
    ]);

    assert.strictEqual(resolveEffectiveKycState({ kycState: kyc, profile }), "not_submitted");
    assert.strictEqual(kyc.application, null);

    const form = createInitialKycForm({ profile, application: kyc.application });
    assert.strictEqual(form.docType, "identity_proof");
    assert.strictEqual(form.fullName, "E3D Farmer One");
    assert.strictEqual(form.phone, "+91 98765 12345");
    assert.strictEqual(form.farmName, "Deccan Terrace Plots");
    assert.strictEqual(form.farmSizeAcres, "4.5");
    assert.strictEqual(form.primaryCrop, "Pomegranate");
    assert.strictEqual(form.farmAddress.pincode, "411001");
  });

  test("2. Client validation blocks invalid file types, >5 MB files, bad fields, and verifies preview cleanup", () => {
    assert.match(validateKycFile(null), /select/i);
    assert.match(
      validateKycFile({ name: "zero.pdf", type: "application/pdf", size: 0 }),
      /empty/i
    );
    assert.match(
      validateKycFile({ name: "evil.svg", type: "image/svg+xml", size: 120 }),
      /only jpeg, png, and pdf/i
    );
    assert.match(
      validateKycFile({ name: "script.exe", type: "application/x-msdownload", size: 512 }),
      /only jpeg, png, and pdf/i
    );
    assert.match(
      validateKycFile({
        name: "huge.pdf",
        type: "application/pdf",
        size: KYC_MAX_FILE_BYTES + 1,
      }),
      /5 mb/i
    );

    assert.strictEqual(
      validateKycFile({ name: "aadhar.png", type: "image/png", size: 1024 }),
      ""
    );
    assert.strictEqual(
      canCreateLocalImagePreview({ type: "image/png" }),
      true
    );
    assert.strictEqual(
      canCreateLocalImagePreview({ type: "application/pdf" }),
      false
    );
    assert.strictEqual(
      canCreateLocalImagePreview({ type: "image/svg+xml" }),
      false
    );

    const revoked = [];
    revokePreviewUrlSafely("blob:mock-preview-1", {
      revokeObjectURL: (u) => revoked.push(u),
    });
    assert.deepStrictEqual(revoked, ["blob:mock-preview-1"]);

    const badForm = validateKycSubmissionForm(
      {
        docType: "identity_proof",
        fullName: "A",
        phone: "123",
        panMasked: "ABCDE1234F",
        farmAddress: { pincode: "123" },
      },
      { name: "ok.pdf", type: "application/pdf", size: 500 }
    );
    assert.strictEqual(badForm.isValid, false);
    assert.ok(badForm.errors.fullName);
    assert.ok(badForm.errors.phone);
    assert.ok(badForm.errors.panMasked);
    assert.ok(badForm.errors["farmAddress.pincode"]);
  });

  test("3. Successful document upload via farmerService transitions to pending_review and allows active doc access", async () => {
    const validForm = {
      docType: "identity_proof",
      fullName: "E3D Farmer One",
      phone: "+91 98765 12345",
      panMasked: "abcde****f",
      farmName: "Deccan Terrace Plots",
      farmSizeAcres: "4.5",
      primaryCrop: "Pomegranate",
      farmAddress: {
        street: "Plot 4, Satara Road",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
    };

    const formData = buildKycSubmissionFormData(
      validForm,
      new Blob([VALID_PDF_BUFFER], { type: "application/pdf" })
    );

    const submitRes = await farmerService.submitMyKyc(formData, farmer1Token);
    assert.strictEqual(submitRes.kycStatus, "pending_review");
    assert.strictEqual(submitRes.application.status, "pending_review");
    assert.strictEqual(submitRes.application.documents.length, 1);
    assert.strictEqual(submitRes.application.documents[0].storageKey, undefined);

    const refreshed = await farmerService.getMyKycStatus(farmer1Token);
    assert.strictEqual(resolveEffectiveKycState({ kycState: refreshed }), "pending_review");
    assert.ok(refreshed.application.submittedAt);

    const { activeDocuments, historicalDocuments } = splitKycDocuments(
      refreshed.application.documents
    );
    assert.strictEqual(activeDocuments.length, 1);
    assert.strictEqual(historicalDocuments.length, 0);

    const access = await farmerService.getMyKycDocumentAccessUrl(
      activeDocuments[0]._id,
      farmer1Token
    );
    assert.ok(access.url.includes("X-Amz-Expires=90"));
    assert.strictEqual(access.storageKey, undefined);
    assert.strictEqual(s3Calls.signed.length, 1);
  });

  test("4. Duplicate submission while pending returns 409; verified state remains locked", async () => {
    const dupFd = buildKycSubmissionFormData(
      { docType: "pan_card", fullName: "E3D Farmer One", phone: "+91 98765 12345" },
      new Blob([VALID_PNG_BUFFER], { type: "image/png" })
    );

    await assert.rejects(
      async () => farmerService.submitMyKyc(dupFd, farmer1Token),
      (err) => {
        assert.strictEqual(err.response?.status, 409);
        assert.match(formatKycHttpError(err), /pending review|verified|already/i);
        return true;
      }
    );
    assert.strictEqual(s3Calls.uploaded.length, 0);

    // Verified state (legacy farmer with null application) resolves cleanly and blocks upload
    const verifiedStatus = await farmerService.getMyKycStatus(legacyVerifiedToken);
    assert.strictEqual(resolveEffectiveKycState({ kycState: verifiedStatus }), "verified");
    assert.strictEqual(verifiedStatus.application, null);
  });

  test("5. Rejected state displays actual rejection reason, preserves history on resubmission, and blocks deleted old doc access", async () => {
    // Transition farmer1's application to rejected directly as admin decision outcome
    const rejectedAt = new Date();
    const updatedApp = await KycApplication.findOneAndUpdate(
      { farmer: farmer1._id },
      {
        $set: {
          status: "rejected",
          rejectionReason: "Document photo was blurred and corners were cropped.",
          reviewedAt: rejectedAt,
          "documents.0.status": "rejected",
        },
        $push: {
          decisionHistory: {
            decision: "rejected",
            reason: "Document photo was blurred and corners were cropped.",
            reviewedAt: rejectedAt,
          },
        },
      },
      { new: true }
    ).lean();
    await User.updateOne({ _id: farmer1._id }, { $set: { kycStatus: "rejected", isVerified: false } });

    const rejectedView = await farmerService.getMyKycStatus(farmer1Token);
    assert.strictEqual(resolveEffectiveKycState({ kycState: rejectedView }), "rejected");
    assert.strictEqual(
      rejectedView.application.rejectionReason,
      "Document photo was blurred and corners were cropped."
    );
    assert.strictEqual(rejectedView.application.decisionHistory.length, 2);

    const oldDocId = updatedApp.documents[0]._id.toString();

    // Resubmit with clear PNG replacement document
    const resubForm = createInitialKycForm({ application: rejectedView.application });
    resubForm.docType = "land_record";
    const resubFd = buildKycSubmissionFormData(
      resubForm,
      new Blob([VALID_PNG_BUFFER], { type: "image/png" })
    );

    const resubRes = await farmerService.submitMyKyc(resubFd, farmer1Token);
    assert.strictEqual(resubRes.kycStatus, "pending_review");
    assert.strictEqual(resubRes.application.documents.length, 2);
    assert.strictEqual(resubRes.application.decisionHistory.length, 3);

    const { activeDocuments, historicalDocuments } = splitKycDocuments(
      resubRes.application.documents
    );
    assert.strictEqual(activeDocuments.length, 1);
    assert.strictEqual(activeDocuments[0].docType, "land_record");
    assert.strictEqual(historicalDocuments.length, 1);
    assert.strictEqual(historicalDocuments[0]._id.toString(), oldDocId);
    assert.strictEqual(historicalDocuments[0].storageDeleted, true);

    // Old superseded doc access fails 404
    await assert.rejects(
      async () => farmerService.getMyKycDocumentAccessUrl(oldDocId, farmer1Token),
      (err) => err.response?.status === 404
    );
  });

  test("6. Failed upload (502/429) surfaces clear error so UI retains selected file for retry", async () => {
    setKycStorageAdapterForTests({
      uploadPrivateObject: async () => {
        throw new Error("Simulated S3 upload failure");
      },
      createPresignedDownloadUrl: async () => ({ url: "unused", expiresInSeconds: 90 }),
      deletePrivateObject: async () => {},
    });

    const fd = buildKycSubmissionFormData(
      { docType: "identity_proof", fullName: "E3D Retry Farmer", phone: "+91 98765 55555" },
      new Blob([VALID_PDF_BUFFER], { type: "application/pdf" })
    );

    await assert.rejects(
      async () => farmerService.submitMyKyc(fd, retryFarmerToken),
      (err) => {
        assert.strictEqual(err.response?.status, 502);
        assert.match(formatKycHttpError(err), /retry|failed/i);
        return true;
      }
    );

    // Hit 429 rate limit after remaining 9 attempts (total 10 allowed per window)
    for (let i = 0; i < 9; i += 1) {
      await assert.rejects(async () => farmerService.submitMyKyc(fd, retryFarmerToken));
    }

    await assert.rejects(
      async () => farmerService.submitMyKyc(fd, retryFarmerToken),
      (err) => {
        assert.strictEqual(err.response?.status, 429);
        assert.match(formatKycHttpError(err), /wait|too many/i);
        return true;
      }
    );

    assert.match(formatKycHttpError({ response: { status: 413 } }), /5 mb/i);
    assert.match(formatKycHttpError({ response: { status: 415 } }), /unsupported/i);
  });

  test("7. Verification.jsx enforces safety rules: no alert/confirm, no hardcoded mocks, trusted URL checks, and cleanup", () => {
    const src = fs.readFileSync(VERIFICATION_JSX_PATH, "utf8");

    assert.strictEqual(/\balert\s*\(/.test(src), false, "Must not use browser alert()");
    assert.strictEqual(/\bconfirm\s*\(/.test(src), false, "Must not use browser confirm()");
    assert.ok(src.includes("revokePreviewUrlSafely"), "Must clean up preview URLs");
    assert.ok(src.includes("preOpenKycDocumentTab"), "Must pre-open placeholder tab synchronously");
    assert.ok(
      src.includes("navigateOrFallbackKycDocumentTab"),
      "Must navigate or display fallback cleanly"
    );
    assert.ok(src.includes("isTrustedKycDocumentUrl"), "Must validate returned signed URL before navigating");
    assert.ok(src.includes("openingDocRef.current"), "Must prevent duplicate rapid clicks via synchronous ref");
    assert.strictEqual(src.includes("storageKey"), false, "UI must never reference private storageKey");

    for (const forbiddenMock of [
      "Green Valley Farms",
      "rajesh@farm.com",
      "#KYC-2024-8832",
      "Simulate Verified",
      "Dec 15, 2024",
      "Dec 17, 2024",
    ]) {
      assert.strictEqual(src.includes(forbiddenMock), false);
    }
  });

  test("8. Pre-open popup helpers enforce synchronous about:blank, immediate opener=null, strict URL trust, close-on-error, and fallback", async () => {
    const trustedSignedUrl =
      "https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/kyc/1/doc.pdf?X-Amz-Expires=90&X-Amz-Signature=ok";

    // Trusted URL validation: accepts HTTPS ap-south-1 AWS S3 or configured trustedHosts; rejects HTTP/untrusted/credentials
    assert.strictEqual(isTrustedKycDocumentUrl(trustedSignedUrl), true);
    assert.strictEqual(
      isTrustedKycDocumentUrl(
        "https://s3.ap-south-1.amazonaws.com/bucket/kyc/doc.pdf?X-Amz-Signature=ok"
      ),
      true
    );
    assert.strictEqual(
      isTrustedKycDocumentUrl("https://cdn.example.test/kyc/doc.pdf", {
        trustedHosts: ["cdn.example.test"],
      }),
      true
    );
    for (const untrustedUrl of [
      "",
      null,
      undefined,
      "http://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/doc.pdf",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://user:pass@terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/doc.pdf",
      "https://evil.example.com/phish.pdf",
      "https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com.evil.com/doc.pdf",
      "https://terrafresh-private-kyc.s3.us-east-1.amazonaws.com/doc.pdf",
    ]) {
      assert.strictEqual(
        isTrustedKycDocumentUrl(untrustedUrl),
        false,
        `Must reject untrusted URL: ${String(untrustedUrl)}`
      );
    }

    // 1. Synchronous pre-open creates about:blank and nulls opener immediately before async delay
    const openCalls = [];
    const replacedUrls = [];
    let closedCount = 0;
    const mockPopup = {
      opener: { origin: "https://terrafresh.local" },
      closed: false,
      location: {
        replace: (u) => replacedUrls.push(u),
      },
      close: () => {
        mockPopup.closed = true;
        closedCount += 1;
      },
    };

    const popup = preOpenKycDocumentTab((url, target, features) => {
      openCalls.push({ url, target, features });
      return mockPopup;
    });
    assert.strictEqual(popup, mockPopup);
    assert.strictEqual(mockPopup.opener, null, "opener must be nulled synchronously");
    assert.deepStrictEqual(openCalls, [{ url: "about:blank", target: "_blank", features: undefined }]);

    // Delayed async response navigates the already-opened popup cleanly
    await new Promise((r) => setTimeout(r, 30));
    const delayedNav = navigateOrFallbackKycDocumentTab(popup, trustedSignedUrl);
    assert.deepStrictEqual(delayedNav, { opened: true, invalidUrl: false, fallbackUrl: "" });
    assert.deepStrictEqual(replacedUrls, [trustedSignedUrl]);
    assert.strictEqual(closedCount, 0);

    // 2. Popup blocked (null) -> returns fallback URL cleanly
    const blockedPopup = preOpenKycDocumentTab(() => null);
    assert.strictEqual(blockedPopup, null);
    const blockedResult = navigateOrFallbackKycDocumentTab(blockedPopup, trustedSignedUrl);
    assert.deepStrictEqual(blockedResult, {
      opened: false,
      invalidUrl: false,
      fallbackUrl: trustedSignedUrl,
    });

    // 3. User closes pre-opened tab before async API responds -> fallback URL appears without throwing
    const closedEarlyPopup = {
      opener: null,
      closed: true,
      location: { replace: () => assert.fail("Must not navigate closed popup") },
      close: () => assert.fail("Must not re-close already closed popup"),
    };
    const closedEarlyResult = navigateOrFallbackKycDocumentTab(closedEarlyPopup, trustedSignedUrl);
    assert.deepStrictEqual(closedEarlyResult, {
      opened: false,
      invalidUrl: false,
      fallbackUrl: trustedSignedUrl,
    });

    // 4. Invalid / untrusted URL closes the blank popup safely and returns invalidUrl: true without fallback
    let invalidClosed = false;
    const blankForInvalid = {
      opener: null,
      closed: false,
      location: { replace: () => assert.fail("Must never navigate to untrusted URL") },
      close: () => {
        blankForInvalid.closed = true;
        invalidClosed = true;
      },
    };
    const invalidRes = navigateOrFallbackKycDocumentTab(
      blankForInvalid,
      "https://evil.example.com/steal"
    );
    assert.deepStrictEqual(invalidRes, { opened: false, invalidUrl: true, fallbackUrl: "" });
    assert.strictEqual(invalidClosed, true);

    // 5. API failure closes the blank popup cleanly via closePopupSafely
    let apiErrClosed = false;
    const blankForApiErr = {
      closed: false,
      close: () => {
        blankForApiErr.closed = true;
        apiErrClosed = true;
      },
    };
    closePopupSafely(blankForApiErr);
    assert.strictEqual(apiErrClosed, true);

    // 6. Source-level Verification.jsx assertions for duplicate-click guard, pre-open order,
    // API error popup cleanup, dismiss, unmount cleanup, and fallback link attributes
    const src = fs.readFileSync(VERIFICATION_JSX_PATH, "utf8");
    assert.match(src, /openingDocRef\.current[\s\S]*preOpenKycDocumentTab\(/);
    assert.match(src, /preOpenKycDocumentTab\([\s\S]*await farmerService\.getMyKycDocumentAccessUrl/);
    assert.match(src, /catch \(err\)[\s\S]*closePopupSafely\(preOpenedTab\)/);
    assert.match(src, /useEffect\([\s\S]*closePopupSafely\(pendingPopupRef\.current\)[\s\S]*setBlockedDocAccess\(null\)/);
    assert.ok(src.includes("Your browser blocked the document popup."));
    assert.ok(src.includes("Open document"));
    assert.ok(src.includes('target="_blank"'));
    assert.ok(src.includes('rel="noopener noreferrer"'));
    assert.ok(src.includes("onClick={() => setBlockedDocAccess(null)}"));
    assert.strictEqual(src.includes("localStorage"), false);
    assert.strictEqual(src.includes("sessionStorage"), false);
  });

  test("9. [L1] Status precedence prefers server KYC/profile states over stale authUser.isVerified and keeps legacy verified fallback", () => {
    const staleVerifiedAuth = { isVerified: true, kycStatus: "verified" };

    // Server rejected via KYC application overrides stale authUser.isVerified
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: {
          status: "rejected",
          kycStatus: "rejected",
          isVerified: false,
          application: { status: "rejected" },
        },
        profile: { isVerified: true, kycStatus: "verified" },
        authUser: staleVerifiedAuth,
      }),
      "rejected"
    );

    // Server pending_review overrides stale authUser.isVerified
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: {
          status: "pending_review",
          kycStatus: "pending_review",
          isVerified: false,
          application: { status: "pending_review" },
        },
        profile: { isVerified: false, kycStatus: "pending_review" },
        authUser: staleVerifiedAuth,
      }),
      "pending_review"
    );

    // Explicit server not_submitted overrides stale authUser.isVerified
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: {
          status: "not_submitted",
          kycStatus: "not_submitted",
          isVerified: false,
          application: null,
        },
        authUser: staleVerifiedAuth,
      }),
      "not_submitted"
    );

    // Server profile status overrides stale authUser when kycState is unavailable
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: null,
        profile: { isVerified: false, kycStatus: "rejected" },
        authUser: staleVerifiedAuth,
      }),
      "rejected"
    );
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: null,
        profile: { isVerified: false, kycStatus: "pending_review" },
        authUser: staleVerifiedAuth,
      }),
      "pending_review"
    );

    // Legacy verified farmer with no KycApplication record resolves to verified
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: {
          status: "verified",
          kycStatus: "verified",
          isVerified: true,
          application: null,
        },
        profile: { isVerified: true, kycStatus: "verified" },
        authUser: { isVerified: false, kycStatus: "not_submitted" },
      }),
      "verified"
    );
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: null,
        profile: { isVerified: true, kycStatus: "not_submitted" },
        authUser: null,
      }),
      "verified"
    );

    // AuthContext fallback applies ONLY when server status is unavailable
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: null,
        profile: null,
        authUser: { isVerified: true },
      }),
      "verified"
    );

    // Unrecognized/empty inputs never invent verified status
    assert.strictEqual(
      resolveEffectiveKycState({
        kycState: { status: "unexpected_value" },
        profile: { kycStatus: "other" },
        authUser: {},
      }),
      "not_submitted"
    );
  });

  test("10. [L3] Successful POST followed by failed GET refresh retains submitted state, allows retry, and prevents duplicate POST", async () => {
    // Minimal response schema without status/application must not fabricate verified/pending status
    assert.strictEqual(
      buildKycStateFromSubmitResponse({ message: "OK" }, { status: "rejected" }).status,
      "rejected"
    );

    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    const l3Farmer = await User.create({
      name: "E3D L3 Refresh Farmer",
      email: `e3d_l3_${Date.now()}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 44444",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      farmName: "Monsoon Ridge",
      isActive: true,
    });
    const l3Token = jwt.sign({ id: l3Farmer._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });

    try {
      const fd = buildKycSubmissionFormData(
        {
          docType: "identity_proof",
          fullName: "E3D L3 Refresh Farmer",
          phone: "+91 98765 44444",
          farmName: "Monsoon Ridge",
        },
        new Blob([VALID_PDF_BUFFER], { type: "application/pdf" })
      );

      let onSubmitSuccessCaptured = null;
      const flowResult = await executeKycSubmissionFlow({
        payload: fd,
        previousKycState: {
          status: "not_submitted",
          kycStatus: "not_submitted",
          isVerified: false,
          application: null,
        },
        submitKyc: (payload) => farmerService.submitMyKyc(payload, l3Token),
        refreshKycData: async () => {
          throw new Error("Simulated GET /api/farmer/kyc network timeout");
        },
        refreshUser: async () => ({ success: true }),
        onSubmitSuccess: (response, nextState) => {
          onSubmitSuccessCaptured = { response, nextState };
        },
      });

      // POST succeeded cleanly despite subsequent GET failure
      assert.strictEqual(flowResult.submitted, true);
      assert.strictEqual(flowResult.submitError, null);
      assert.strictEqual(flowResult.refreshed, false);
      assert.match(flowResult.refreshError?.message || "", /timeout/i);
      assert.ok(onSubmitSuccessCaptured);
      assert.strictEqual(flowResult.nextKycState.kycStatus, "pending_review");
      assert.strictEqual(flowResult.nextKycState.isVerified, false);
      assert.strictEqual(flowResult.nextKycState.application.status, "pending_review");
      assert.strictEqual(
        resolveEffectiveKycState({
          kycState: flowResult.nextKycState,
          authUser: { isVerified: true, kycStatus: "verified" },
        }),
        "pending_review"
      );

      // Duplicate POST attempt is blocked on backend (409) and performs zero extra S3 uploads
      const uploadCountBeforeDup = s3Calls.uploaded.length;
      const dupResult = await executeKycSubmissionFlow({
        payload: fd,
        previousKycState: flowResult.nextKycState,
        submitKyc: (payload) => farmerService.submitMyKyc(payload, l3Token),
      });
      assert.strictEqual(dupResult.submitted, false);
      assert.strictEqual(dupResult.submitError?.response?.status, 409);
      assert.strictEqual(s3Calls.uploaded.length, uploadCountBeforeDup);

      // Auth refresh returning { success: false } after POST also surfaces refreshError without masking submission
      const authFailOnly = await executeKycSubmissionFlow({
        payload: { mock: true },
        previousKycState: null,
        submitKyc: async () => ({
          message: "Accepted",
          kycStatus: "pending_review",
          isVerified: false,
          application: { status: "pending_review", documents: [] },
        }),
        refreshKycData: async () => ({ ok: true }),
        refreshUser: async () => ({ success: false, message: "Session sync failed" }),
      });
      assert.strictEqual(authFailOnly.submitted, true);
      assert.strictEqual(authFailOnly.refreshed, false);
      assert.match(authFailOnly.refreshError?.message || "", /Session sync failed/i);

      // Retry GET refresh recovers cleanly with authoritative pending_review status
      const retriedKyc = await farmerService.getMyKycStatus(l3Token);
      assert.strictEqual(resolveEffectiveKycState({ kycState: retriedKyc }), "pending_review");
    } finally {
      await KycApplication.deleteMany({ farmer: l3Farmer._id });
      await User.deleteOne({ _id: l3Farmer._id });
    }
  });

  test("11. [L2/L3 Source-Level Checks] Verification.jsx wires refresh warning/retry, duplicate-submit guard, and accessible file input controls", () => {
    // Note: No React DOM/jsdom test harness is installed in this repository; this verifies static JSX structure.
    const src = fs.readFileSync(VERIFICATION_JSX_PATH, "utf8");

    // L3 duplicate submission prevention + non-blocking refresh warning & retry
    assert.ok(src.includes("submittingRef.current"), "Must enforce synchronous duplicate-submit ref");
    assert.ok(src.includes("submissionAcceptedLock"), "Must lock resubmission once POST is accepted");
    assert.ok(src.includes("executeKycSubmissionFlow"), "Must use isolated submission/refresh flow");
    assert.ok(src.includes("refreshWarning"), "Must expose non-blocking refreshWarning state");
    assert.ok(src.includes("handleRetryRefresh"), "Must provide retry handler");
    assert.ok(src.includes("Retry Refresh"), "Must render Retry Refresh button");

    // L2 accessible file input, associated labels, and keyboard focus styling
    assert.match(
      src,
      /<label[\s\S]*htmlFor="kyc-file-input"[\s\S]*Replacement Verification Document \*/,
      "Field label must associate cleanly with #kyc-file-input"
    );
    assert.match(
      src,
      /<input[\s\S]*id="kyc-file-input"[\s\S]*type="file"[\s\S]*className="peer sr-only"/,
      "File input must stay accessible via peer sr-only (not hidden/display:none)"
    );
    assert.ok(
      src.includes('aria-describedby={\n                    fieldErrors.document ? "kyc-file-hint kyc-file-error" : "kyc-file-hint"') ||
        src.includes("kyc-file-hint"),
      "File input must associate descriptive hint/error text"
    );
    assert.ok(
      src.includes("peer-focus-visible:ring-2") && src.includes("peer-focus-visible:ring-emerald-500"),
      "Upload dropzone label must show visible keyboard focus ring when file input is focused"
    );
    assert.ok(
      src.includes("Replace Document") &&
        src.includes("peer-focus-visible:[&_[data-kyc-replace]]:ring-2"),
      "Replace Document control must show visible keyboard focus ring when file input is focused"
    );
  });
});
