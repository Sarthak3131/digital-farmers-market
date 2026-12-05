import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import crypto from "node:crypto";
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";

import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";
const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

describe("PHASE 8C STEP 4D-E1: Farmer Profile Foundation & KYC Model Security", () => {
  let testFarmer1, testFarmer2, legacyFarmer, legacyUnverifiedFarmer, testConsumer, testAdmin;
  let farmer1Token, legacyFarmerToken, legacyUnverifiedToken, consumerToken, adminToken;
  const createdUserIds = [];
  let isolatedKycDb = null;
  let ipCounter = 90;

  const authRequest = (path, body) =>
    fetch(`${BASE_URL}/api/auth${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": `198.51.100.${ipCounter++}`,
      },
      body: JSON.stringify(body),
    });

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(
        process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market"
      );
    }

    isolatedKycDb = mongoose.connection.useDb("terrafresh_4de1_kyc_isolated");
    const IsolatedKyc = isolatedKycDb.model("KycApplication", KycApplication.schema);
    await IsolatedKyc.createIndexes();

    const suffix = Date.now();
    const hashedPassword = await bcrypt.hash("TestPass123!", 10);

    testFarmer1 = await User.create({
      name: "Test Farmer One",
      email: `test_4de1_f1_${suffix}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      isActive: true,
      farmName: "Initial Farm",
      location: "Pune",
    });

    testFarmer2 = await User.create({
      name: "Test Farmer Two",
      email: `test_4de1_f2_${suffix}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: true,
      isActive: true,
      farmName: "Other Farmer Original Farm",
    });

    // Legacy raw farmer doc inserted without Step 4D-E1 fields, preserving historical User.documents
    const legacyInsert = await User.collection.insertOne({
      name: "Legacy Farmer PreE1",
      email: `test_4de1_leg_${suffix}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 11111",
      role: "farmer",
      isActive: true,
      isVerified: true,
      farmName: "Legacy Farm Co",
      location: "Nashik",
      riskScore: "Low",
      documents: [
        {
          _id: new mongoose.Types.ObjectId(),
          docType: "Aadhar",
          idNumber: "XXXX-XXXX-4589",
          status: "valid",
          url: "https://example.com/docs/legacy-aadhar.pdf",
          submittedAt: new Date(),
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    legacyFarmer = await User.findById(legacyInsert.insertedId).lean();

    const legacyUnverifiedInsert = await User.collection.insertOne({
      name: "Legacy Unverified Farmer PreE1",
      email: `test_4de1_leg_unv_${suffix}@test.com`,
      password: hashedPassword,
      phone: "+91 98765 22222",
      role: "farmer",
      isActive: true,
      isVerified: false,
      farmName: "Pending Legacy Farm",
      location: "Nagpur",
      riskScore: "Medium",
      documents: [
        {
          _id: new mongoose.Types.ObjectId(),
          docType: "Aadhar",
          idNumber: "XXXX-XXXX-8888",
          status: "pending",
          url: "https://example.com/docs/legacy-pending.pdf",
          submittedAt: new Date(),
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    legacyUnverifiedFarmer = await User.findById(legacyUnverifiedInsert.insertedId).lean();

    testConsumer = await User.create({
      name: "Test Consumer 4DE1",
      email: `test_4de1_c_${suffix}@test.com`,
      password: hashedPassword,
      role: "consumer",
      isActive: true,
      isVerified: true,
    });

    testAdmin = await User.create({
      name: "Test Admin 4DE1",
      email: `test_4de1_a_${suffix}@test.com`,
      password: hashedPassword,
      role: "admin",
      isActive: true,
      isVerified: true,
    });

    createdUserIds.push(
      testFarmer1._id,
      testFarmer2._id,
      legacyFarmer._id,
      legacyUnverifiedFarmer._id,
      testConsumer._id,
      testAdmin._id
    );

    farmer1Token = jwt.sign({ id: testFarmer1._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    legacyFarmerToken = jwt.sign({ id: legacyFarmer._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    legacyUnverifiedToken = jwt.sign({ id: legacyUnverifiedFarmer._id, role: "farmer" }, JWT_SECRET, { expiresIn: "1h" });
    consumerToken = jwt.sign({ id: testConsumer._id, role: "consumer" }, JWT_SECRET, { expiresIn: "1h" });
    adminToken = jwt.sign({ id: testAdmin._id, role: "admin" }, JWT_SECRET, { expiresIn: "1h" });
  });

  after(async () => {
    if (isolatedKycDb) {
      await isolatedKycDb.dropDatabase();
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  test("1. Unauthenticated caller receives 401 and Consumer/Admin receive 403 on /api/farmer/profile (real HTTP)", async () => {
    const unauthGet = await fetch(`${BASE_URL}/api/farmer/profile`);
    assert.strictEqual(unauthGet.status, 401);

    const unauthPut = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ farmName: "Hacked" }),
    });
    assert.strictEqual(unauthPut.status, 401);

    const consGet = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${consumerToken}` },
    });
    assert.strictEqual(consGet.status, 403);

    const consPut = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${consumerToken}` },
      body: JSON.stringify({ farmName: "Consumer Farm" }),
    });
    assert.strictEqual(consPut.status, 403);

    const adminGet = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(adminGet.status, 403);
  });

  test("2. Authenticated farmer can GET and PUT own allowlisted profile without exposing password, documents, or riskScore (real HTTP + MongoDB)", async () => {
    const getRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${farmer1Token}` },
    });
    assert.strictEqual(getRes.status, 200);
    const initial = await getRes.json();

    assert.strictEqual(initial._id, testFarmer1._id.toString());
    assert.strictEqual(initial.farmName, "Initial Farm");
    assert.strictEqual(initial.kycStatus, "not_submitted");
    assert.strictEqual(initial.password, undefined);
    assert.strictEqual(initial.documents, undefined);
    assert.strictEqual(initial.riskScore, undefined);

    const putRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
      body: JSON.stringify({
        name: "Test Farmer One Updated",
        phone: "+91 98765 43210",
        farmName: "Sahyadri Organic Valley",
        location: "Satara, Maharashtra",
        farmAddress: {
          street: "Plot 12, River Road",
          city: "Satara",
          state: "Maharashtra",
          pincode: "415001",
        },
        farmSizeAcres: 12.5,
        primaryCrops: ["Tomatoes", "Onions", "tomatoes", "Pomegranate"],
        bio: "Organic vegetable producer focused on zero-pesticide harvests.",
      }),
    });

    assert.strictEqual(putRes.status, 200);
    const updated = await putRes.json();

    assert.strictEqual(updated.name, "Test Farmer One Updated");
    assert.strictEqual(updated.phone, "+91 98765 43210");
    assert.strictEqual(updated.farmName, "Sahyadri Organic Valley");
    assert.deepStrictEqual(updated.farmAddress, {
      street: "Plot 12, River Road",
      city: "Satara",
      state: "Maharashtra",
      pincode: "415001",
    });
    assert.strictEqual(updated.farmSizeAcres, 12.5);
    assert.deepStrictEqual(updated.primaryCrops, ["Tomatoes", "Onions", "Pomegranate"]);
    assert.strictEqual(updated.bio, "Organic vegetable producer focused on zero-pesticide harvests.");
    assert.strictEqual(updated.isVerified, false);
    assert.strictEqual(updated.password, undefined);
    assert.strictEqual(updated.documents, undefined);
    assert.strictEqual(updated.riskScore, undefined);

    // Confirm /api/auth/me also returns authoritative refreshed profile without private docs
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${farmer1Token}` },
    });
    assert.strictEqual(meRes.status, 200);
    const me = await meRes.json();
    assert.strictEqual(me.farmName, "Sahyadri Organic Valley");
    assert.strictEqual(me.password, undefined);
    assert.strictEqual(me.documents, undefined);
    assert.strictEqual(me.riskScore, undefined);
  });

  test("3. Restricted governance fields and foreign userId tampering are strictly rejected (HTTP 400 + zero DB mutation)", async () => {
    const attackPayloads = [
      { isVerified: true },
      { role: "admin" },
      { isActive: false },
      { riskScore: "High" },
      { kycStatus: "verified" },
      { documents: [{ docType: "Aadhar", url: "https://evil.example/fake.pdf" }] },
      { password: "NewPassword123!" },
      { email: "hijack@evil.com" },
      { id: testFarmer2._id.toString() },
      { farmerId: testFarmer2._id.toString() },
      { userId: testFarmer2._id.toString(), farmName: "Hijacked" },
      { _id: testFarmer2._id.toString(), farmName: "Hijacked" },
    ];

    for (const payload of attackPayloads) {
      const res = await fetch(`${BASE_URL}/api/farmer/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
        body: JSON.stringify(payload),
      });
      assert.strictEqual(res.status, 400, `Forbidden payload ${JSON.stringify(payload)} must return 400`);
    }

    // Operator injection sanitized safely by global mongoSanitize with zero DB mutation
    const opRes1 = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
      body: JSON.stringify({ $set: { role: "admin", isVerified: true } }),
    });
    assert.ok([200, 400].includes(opRes1.status));

    const opRes2 = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
      body: JSON.stringify({ farmAddress: { $ne: "Satara" } }),
    });
    assert.ok([200, 400].includes(opRes2.status));

    const dbSelf = await User.findById(testFarmer1._id).lean();
    assert.strictEqual(dbSelf.isVerified, false);
    assert.strictEqual(dbSelf.role, "farmer");
    assert.strictEqual(dbSelf.isActive, true);
    assert.strictEqual(dbSelf.kycStatus, "not_submitted");
    assert.strictEqual(dbSelf.farmAddress.city, "Satara");

    const dbOther = await User.findById(testFarmer2._id).lean();
    assert.strictEqual(dbOther.farmName, "Other Farmer Original Farm", "Other farmer must never be modified");
  });

  test("4. Invalid inputs & farmSizeAcres whitespace/clearing/boundary validation (real HTTP + MongoDB)", async () => {
    const invalidPayloads = [
      { farmSizeAcres: -0.1 },
      { farmSizeAcres: -2 },
      { farmSizeAcres: "-5" },
      { farmSizeAcres: 100001 },
      { farmSizeAcres: "not-a-number" },
      { farmSizeAcres: "12abc" },
      { farmSizeAcres: "1e3" },
      { farmSizeAcres: "NaN" },
      { farmSizeAcres: true },
      { farmSizeAcres: ["10"] },
      { phone: "123" },
      { phone: "invalid-phone-abc" },
      { phone: "987+654-3210" },
      { farmAddress: null },
      { farmAddress: ["street"] },
      { farmAddress: { pincode: "12AB" } },
      { farmAddress: { pincode: "40001" } },
      { farmAddress: { unknownKey: "x" } },
      { bio: "x".repeat(501) },
      { primaryCrops: "Tomatoes" },
      { primaryCrops: ["", "Onions"] },
      { primaryCrops: ["x".repeat(51)] },
      { primaryCrops: Array.from({ length: 16 }, (_, i) => `Crop${i}`) },
      { name: "A" },
    ];

    for (const payload of invalidPayloads) {
      const res = await fetch(`${BASE_URL}/api/farmer/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
        body: JSON.stringify(payload),
      });
      assert.strictEqual(res.status, 400, `Invalid payload ${JSON.stringify(payload)} must return 400`);
    }

    // L1: Whitespace-only farmSizeAcres MUST clear to null (NEVER coerce to 0)
    const wsClearRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
      body: JSON.stringify({ farmSizeAcres: "   " }),
    });
    assert.strictEqual(wsClearRes.status, 200);
    const wsCleared = await wsClearRes.json();
    assert.strictEqual(wsCleared.farmSizeAcres, null, "Whitespace farmSizeAcres must clear to null, not 0");

    // Empty string & null also clear farmSizeAcres cleanly
    for (const clearVal of ["", null]) {
      const clearRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
        body: JSON.stringify({ farmSizeAcres: clearVal }),
      });
      assert.strictEqual(clearRes.status, 200);
      assert.strictEqual((await clearRes.json()).farmSizeAcres, null);
    }

    // Valid boundaries: numeric 0, trimmed decimal string " 24.5 ", and max 100000
    for (const [input, expected] of [
      [0, 0],
      [" 24.5 ", 24.5],
      [100000, 100000],
    ]) {
      const okRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmer1Token}` },
        body: JSON.stringify({ farmSizeAcres: input }),
      });
      assert.strictEqual(okRes.status, 200, `Valid farmSizeAcres ${JSON.stringify(input)} must succeed`);
      assert.strictEqual((await okRes.json()).farmSizeAcres, expected);
    }
  });

  test("5. KycApplication enforces unique farmer constraint, strict storageKey allowlist, and masked PAN validation (isolated DB)", async () => {
    const IsolatedKyc = isolatedKycDb.model("KycApplication", KycApplication.schema);
    const validKey1 = `kyc-${crypto.randomUUID()}.pdf`;
    const validKey2 = `farmers/${testFarmer1._id.toString()}/land_record-01.png`;

    const kyc = await IsolatedKyc.create({
      farmer: testFarmer1._id,
      status: "pending_review",
      applicantDetails: {
        fullName: "Test Farmer One",
        phone: "+91 98765 43210",
        panMasked: "ABCDE****F",
        farmName: "Sahyadri Organic Valley",
        farmSizeAcres: 12.5,
        primaryCrop: "Tomatoes",
        farmAddress: { city: "Satara", state: "Maharashtra", pincode: "415001" },
      },
      documents: [
        {
          docType: "identity_proof",
          storageKey: validKey1,
          originalName: "aadhar.pdf",
          mimeType: "application/pdf",
          sizeBytes: 245760,
          status: "pending",
        },
        {
          docType: "land_record",
          storageKey: validKey2,
          originalName: "7-12.png",
          mimeType: "image/png",
          sizeBytes: 120000,
          status: "pending",
        },
      ],
      decisionHistory: [
        {
          decision: "pending_review",
          reason: "Initial submission",
        },
      ],
    });
    assert.ok(kyc._id);

    // Duplicate KYC application for the exact same farmer MUST fail with duplicate key error
    await assert.rejects(
      async () =>
        IsolatedKyc.create({
          farmer: testFarmer1._id,
          applicantDetails: {
            fullName: "Duplicate App",
            phone: "+91 98765 43210",
          },
        }),
      (err) => err.code === 11000
    );

    // L2: Unsafe paths, URL schemes, drive paths, colons, backslashes, traversal, query/spaces MUST fail validation
    for (const unsafeKey of [
      "https://example.com/public/doc.pdf",
      "http://example.com/public/doc.pdf",
      "file:///etc/passwd",
      "s3://private-bucket/key.pdf",
      "/var/uploads/secret.pdf",
      "C:\\uploads\\secret.pdf",
      "C:/uploads/secret.pdf",
      "bucket:folder/secret.pdf",
      "folder\\secret.pdf",
      "../escape/doc.pdf",
      "farmers/../secret.pdf",
      "farmers//secret.pdf",
      "farmers/sub/",
      "%2e%2e/secret.pdf",
      "kyc-doc.pdf?download=1",
      "kyc doc with space.pdf",
    ]) {
      await assert.rejects(
        async () =>
          IsolatedKyc.create({
            farmer: testFarmer2._id,
            applicantDetails: { fullName: "Two", phone: "9876543210" },
            documents: [
              {
                docType: "identity_proof",
                storageKey: unsafeKey,
                mimeType: "application/pdf",
                sizeBytes: 1024,
              },
            ],
          }),
        (err) => err.name === "ValidationError",
        `Unsafe storageKey '${unsafeKey}' MUST be rejected`
      );
    }

    // L2: Unmasked PAN and raw PAN/Aadhaar digits MUST fail validation; properly masked PAN succeeds
    for (const badPan of [
      "ABCDE1234F",
      "ABCDE123*F",
      "XXXXX1234F",
      "1234",
      "123456789012",
      "XXXXXXXXXF",
    ]) {
      await assert.rejects(
        async () =>
          IsolatedKyc.create({
            farmer: testFarmer2._id,
            applicantDetails: {
              fullName: "Two",
              phone: "9876543210",
              panMasked: badPan,
            },
          }),
        (err) => err.name === "ValidationError",
        `Unmasked or numeric panMasked '${badPan}' MUST be rejected`
      );
    }

    const validMaskedApp = await IsolatedKyc.create({
      farmer: testFarmer2._id,
      applicantDetails: {
        fullName: "Two",
        phone: "9876543210",
        panMasked: "AB*******F",
      },
    });
    assert.strictEqual(validMaskedApp.applicantDetails.panMasked, "AB*******F");
  });

  test("6. Legacy verified and unverified farmers with missing kycStatus preserve User.documents across reads & PUT", async () => {
    // 6a. Legacy verified farmer on GET /api/farmer/profile and GET /api/auth/me
    const profRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${legacyFarmerToken}` },
    });
    assert.strictEqual(profRes.status, 200);
    const prof = await profRes.json();

    assert.strictEqual(prof.farmName, "Legacy Farm Co");
    assert.strictEqual(prof.isVerified, true);
    assert.strictEqual(prof.kycStatus, "verified", "Legacy verified farmer defaults safely to verified");
    assert.deepStrictEqual(prof.farmAddress, { street: "", city: "", state: "", pincode: "" });
    assert.deepStrictEqual(prof.primaryCrops, []);
    assert.strictEqual(prof.documents, undefined, "Legacy User.documents must never leak via profile response");

    const meRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${legacyFarmerToken}` },
    });
    assert.strictEqual(meRes.status, 200);
    const me = await meRes.json();
    assert.strictEqual(me.isVerified, true);
    assert.strictEqual(me.kycStatus, "verified");
    assert.strictEqual(me.documents, undefined);

    // 6b. Legacy unverified farmer with documents updates profile without overwriting/losing historical documents
    const unvProfRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${legacyUnverifiedToken}` },
    });
    assert.strictEqual(unvProfRes.status, 200);
    const unvProf = await unvProfRes.json();
    assert.strictEqual(unvProf.isVerified, false);
    assert.strictEqual(unvProf.kycStatus, "not_submitted");
    assert.strictEqual(unvProf.documents, undefined);

    const putLegacyRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${legacyUnverifiedToken}` },
      body: JSON.stringify({ bio: "Growing oranges in Vidarbha." }),
    });
    assert.strictEqual(putLegacyRes.status, 200);
    const updatedUnv = await putLegacyRes.json();
    assert.strictEqual(updatedUnv.isVerified, false);
    assert.strictEqual(updatedUnv.kycStatus, "not_submitted");
    assert.strictEqual(updatedUnv.documents, undefined);

    // Verify historical User.documents remained intact in database and zero KycApplication duplicates auto-created
    const rawLegacy = await User.findById(legacyFarmer._id).lean();
    assert.strictEqual(rawLegacy.documents.length, 1);
    assert.strictEqual(rawLegacy.documents[0].url, "https://example.com/docs/legacy-aadhar.pdf");

    const rawUnv = await User.findById(legacyUnverifiedFarmer._id).lean();
    assert.strictEqual(rawUnv.documents.length, 1);
    assert.strictEqual(rawUnv.documents[0].url, "https://example.com/docs/legacy-pending.pdf");

    const autoCreatedKyc = await KycApplication.findOne({ farmer: legacyFarmer._id }).lean();
    assert.strictEqual(autoCreatedKyc, null);
  });

  test("7. Admin verify/reject synchronizes isVerified, kycStatus, and documents across register/login/me/profile (real HTTP + MongoDB)", async () => {
    const email = `test_4de1_sync_${Date.now()}@test.com`;
    const password = "SyncPassword123!";

    // L3: Registration response returns initial kycStatus: "not_submitted"
    const regRes = await authRequest("/register", {
      name: "Sync Test Farmer",
      email,
      password,
      role: "farmer",
    });
    assert.strictEqual(regRes.status, 201);
    const regData = await regRes.json();
    const syncFarmerId = regData.user._id;
    createdUserIds.push(syncFarmerId);

    assert.strictEqual(regData.user.isVerified, false);
    assert.strictEqual(regData.user.kycStatus, "not_submitted");
    assert.strictEqual(regData.user.password, undefined);
    assert.strictEqual(regData.user.documents, undefined);

    // Attach historical User.documents directly on user to verify admin rejection enum compatibility
    await User.updateOne(
      { _id: syncFarmerId },
      {
        $set: {
          documents: [
            {
              docType: "Aadhar",
              url: "https://example.com/docs/sync-doc.pdf",
              status: "pending",
              idNumber: "XXXX-XXXX-1234",
            },
          ],
        },
      }
    );

    // H1: Admin approves farmer whose persisted kycStatus is "not_submitted"
    const approveRes = await fetch(`${BASE_URL}/api/admin/farmers/${syncFarmerId}/verify`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(approveRes.status, 200);
    const approveBody = await approveRes.json();
    assert.strictEqual(approveBody.isVerified, true);
    assert.strictEqual(approveBody.kycStatus, "verified");

    // Verify consistency across DB, login, /api/auth/me, and /api/farmer/profile
    const loginAfterVerifyRes = await authRequest("/login", {
      email,
      password,
      expectedRole: "farmer",
    });
    assert.strictEqual(loginAfterVerifyRes.status, 200);
    const loginAfterVerify = await loginAfterVerifyRes.json();
    assert.strictEqual(loginAfterVerify.user.isVerified, true);
    assert.strictEqual(loginAfterVerify.user.kycStatus, "verified");

    const farmerToken = loginAfterVerify.token;
    const meVerifyRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${farmerToken}` },
    });
    const meVerify = await meVerifyRes.json();
    assert.strictEqual(meVerify.isVerified, true);
    assert.strictEqual(meVerify.kycStatus, "verified");

    const profVerifyRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${farmerToken}` },
    });
    const profVerify = await profVerifyRes.json();
    assert.strictEqual(profVerify.isVerified, true);
    assert.strictEqual(profVerify.kycStatus, "verified");

    // Verify no KycApplication was silently created during legacy admin approval
    assert.strictEqual(await KycApplication.findOne({ farmer: syncFarmerId }).lean(), null);

    // H1: Admin rejects previously verified farmer WITH existing documents (must set doc.status = "rejected", NOT "invalid")
    const rejectRes = await fetch(`${BASE_URL}/api/admin/farmers/${syncFarmerId}/reject`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(rejectRes.status, 200, "Admin rejection with existing User.documents must succeed cleanly");
    const rejectBody = await rejectRes.json();
    assert.strictEqual(rejectBody.isVerified, false);
    assert.strictEqual(rejectBody.kycStatus, "rejected");

    const dbAfterReject = await User.findById(syncFarmerId).lean();
    assert.strictEqual(dbAfterReject.isVerified, false);
    assert.strictEqual(dbAfterReject.kycStatus, "rejected");
    assert.strictEqual(dbAfterReject.documents[0].status, "rejected");

    const loginAfterRejectRes = await authRequest("/login", {
      email,
      password,
      expectedRole: "farmer",
    });
    const loginAfterReject = await loginAfterRejectRes.json();
    assert.strictEqual(loginAfterReject.user.isVerified, false);
    assert.strictEqual(loginAfterReject.user.kycStatus, "rejected");

    const meRejectRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${farmerToken}` },
    });
    const meReject = await meRejectRes.json();
    assert.strictEqual(meReject.isVerified, false);
    assert.strictEqual(meReject.kycStatus, "rejected");

    const profRejectRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      headers: { Authorization: `Bearer ${farmerToken}` },
    });
    const profReject = await profRejectRes.json();
    assert.strictEqual(profReject.isVerified, false);
    assert.strictEqual(profReject.kycStatus, "rejected");

    // Profile PUT remains forbidden from mutating isVerified or kycStatus
    const tamperRes = await fetch(`${BASE_URL}/api/farmer/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${farmerToken}` },
      body: JSON.stringify({ isVerified: true, kycStatus: "verified" }),
    });
    assert.strictEqual(tamperRes.status, 400);
  });
});
