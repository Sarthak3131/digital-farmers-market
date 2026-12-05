import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import User, { resolveKycStatus } from "../models/User.js";
import farmerService from "../../frontent/src/services/farmerService.js";
import { createAuthSessionManager } from "../../frontent/src/context/authSession.js";
import {
  createInitialProfileForm,
  validateFarmerProfileForm,
  addCropsFromInput,
  buildProfileUpdatePayload,
  areProfileFormsEqual,
  resolveFarmerVerificationState,
  getVerificationDisplayMeta,
} from "../../frontent/src/utils/farmerProfile.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTENT_DIR = path.resolve(__dirname, "../../frontent/src/pages/farmer");
const API_URL = "http://127.0.0.1:5000/api";
const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

describe("PHASE 8C STEP 4D-E2: Farmer Profile UI, Validation, Auth Sync & Verification Status", () => {
  let farmerUser, farmerToken;
  const createdUserIds = [];

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(
        process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market"
      );
    }

    const hashedPassword = await bcrypt.hash("TestPass123!", 10);
    farmerUser = await User.create({
      name: "Step 4DE2 Farmer",
      email: `test_4de2_farmer_${Date.now()}@test.com`,
      password: hashedPassword,
      role: "farmer",
      isVerified: false,
      isActive: true,
      phone: "+91 98765 43210",
      farmName: "Deccan Terrace Farm",
      location: "Pune",
      farmSizeAcres: 0,
      primaryCrops: ["Pomegranate"],
      bio: "Initial bio",
    });
    createdUserIds.push(farmerUser._id);

    farmerToken = jwt.sign({ id: farmerUser._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  test("1. Profile loading & field population preserve zero, decimals, and empty optionals cleanly", async () => {
    const profile = await farmerService.getMyProfile(farmerToken);
    assert.strictEqual(profile.name, "Step 4DE2 Farmer");
    assert.strictEqual(profile.farmSizeAcres, 0);
    assert.strictEqual(profile.kycStatus, "not_submitted");

    const formFromServer = createInitialProfileForm(profile);
    assert.strictEqual(formFromServer.name, "Step 4DE2 Farmer");
    assert.strictEqual(formFromServer.phone, "+91 98765 43210");
    assert.strictEqual(formFromServer.farmSizeAcres, "0", "Zero acres must populate as '0', not empty string");
    assert.deepStrictEqual(formFromServer.farmAddress, {
      street: "",
      city: "",
      state: "",
      pincode: "",
    });
    assert.deepStrictEqual(formFromServer.primaryCrops, ["Pomegranate"]);

    // Null/undefined farmSizeAcres populates as ""
    const emptyForm = createInitialProfileForm({ name: "Clean Slate", farmSizeAcres: null });
    assert.strictEqual(emptyForm.farmSizeAcres, "");
    assert.strictEqual(emptyForm.bio, "");
    assert.deepStrictEqual(emptyForm.primaryCrops, []);

    // Decimal populates cleanly
    const decimalForm = createInitialProfileForm({ name: "Dec Farm", farmSizeAcres: 12.75 });
    assert.strictEqual(decimalForm.farmSizeAcres, "12.75");
  });

  test("2. Profile validation accepts zero, decimals, empty optionals, and Indian +91 phones; rejects invalid inputs", () => {
    // Valid with zero and empty optionals
    const validZero = validateFarmerProfileForm({
      name: "Asha Deshmukh",
      phone: "",
      farmName: "",
      location: "",
      farmAddress: { street: "", city: "", state: "", pincode: "" },
      farmSizeAcres: "0",
      primaryCrops: [],
      bio: "",
    });
    assert.strictEqual(validZero.isValid, true);

    // Valid decimal, whitespace clearing, +91 phone, valid Indian pincode
    const validDecimal = validateFarmerProfileForm({
      name: "Asha Deshmukh",
      phone: "+91 98765 43210",
      farmName: "Sahyadri Greens",
      location: "Satara",
      farmAddress: {
        street: "Gut 42",
        city: "Satara",
        state: "Maharashtra",
        pincode: "415001",
      },
      farmSizeAcres: "14.25",
      primaryCrops: ["Tomatoes", "Onions"],
      bio: "Growing clean produce.",
    });
    assert.strictEqual(validDecimal.isValid, true);

    const validClearWhitespace = validateFarmerProfileForm({
      name: "Asha",
      farmSizeAcres: "   ",
    });
    assert.strictEqual(validClearWhitespace.isValid, true);

    // Invalid cases
    const invalidCases = [
      [{ name: "" }, "name"],
      [{ name: "A" }, "name"],
      [{ name: "Asha", phone: "12345" }, "phone"],
      [{ name: "Asha", phone: "987+654-3210" }, "phone"],
      [{ name: "Asha", farmAddress: { pincode: "4150" } }, "farmAddress.pincode"],
      [{ name: "Asha", farmAddress: { pincode: "ABC123" } }, "farmAddress.pincode"],
      [{ name: "Asha", farmSizeAcres: "-1" }, "farmSizeAcres"],
      [{ name: "Asha", farmSizeAcres: "100001" }, "farmSizeAcres"],
      [{ name: "Asha", farmSizeAcres: "12abc" }, "farmSizeAcres"],
      [{ name: "Asha", bio: "x".repeat(501) }, "bio"],
      [
        {
          name: "Asha",
          primaryCrops: Array.from({ length: 16 }, (_, i) => `Crop${i}`),
        },
        "primaryCrops",
      ],
      [{ name: "Asha", primaryCrops: ["x".repeat(51)] }, "primaryCrops"],
    ];

    for (const [partial, expectedKey] of invalidCases) {
      const merged = { ...createInitialProfileForm(), ...partial };
      const res = validateFarmerProfileForm(merged);
      assert.strictEqual(res.isValid, false, `Expected invalid for ${expectedKey}`);
      assert.ok(res.errors[expectedKey], `Expected error under key ${expectedKey}`);
    }
  });

  test("3. buildProfileUpdatePayload enforces strict allowlist boundaries and addCropsFromInput deduplicates", () => {
    const formWithGovernanceNoise = {
      ...createInitialProfileForm({
        name: "  Vikram Sawant  ",
        phone: "  +91 98220 11223  ",
        farmName: "  Konkan Orchards ",
        location: "  Ratnagiri ",
        farmAddress: {
          street: "  Plot 9 ",
          city: " Ratnagiri ",
          state: " Maharashtra ",
          pincode: " 415612 ",
        },
        farmSizeAcres: "  7.5 ",
        primaryCrops: ["Mango", "mango", "Cashew"],
        bio: "  Alphonso specialist  ",
      }),
      email: "attacker@evil.com",
      role: "admin",
      isVerified: true,
      kycStatus: "verified",
      documents: [{ docType: "fake" }],
      riskScore: "High",
      _id: "000000000000000000000000",
      password: "hack",
    };

    const payload = buildProfileUpdatePayload(formWithGovernanceNoise);
    assert.deepStrictEqual(Object.keys(payload).sort(), [
      "bio",
      "farmAddress",
      "farmName",
      "farmSizeAcres",
      "location",
      "name",
      "phone",
      "primaryCrops",
    ]);
    assert.strictEqual(payload.email, undefined);
    assert.strictEqual(payload.isVerified, undefined);
    assert.strictEqual(payload.kycStatus, undefined);
    assert.strictEqual(payload.role, undefined);
    assert.strictEqual(payload.documents, undefined);
    assert.strictEqual(payload.farmSizeAcres, 7.5);
    assert.deepStrictEqual(payload.primaryCrops, ["Mango", "Cashew"]);

    // Whitespace clearing becomes null
    assert.strictEqual(
      buildProfileUpdatePayload({ name: "Test", farmSizeAcres: "   " }).farmSizeAcres,
      null
    );
    assert.strictEqual(
      buildProfileUpdatePayload({ name: "Test", farmSizeAcres: "0" }).farmSizeAcres,
      0
    );

    const cropAdd = addCropsFromInput(["Tomatoes"], "tomatoes, Spinach, Onions");
    assert.strictEqual(cropAdd.error, null);
    assert.deepStrictEqual(cropAdd.nextCrops, ["Tomatoes", "Spinach", "Onions"]);

    // Dirty tracking detects edits accurately
    const f1 = createInitialProfileForm({ name: "A", farmSizeAcres: 5 });
    const f2 = createInitialProfileForm({ name: "A", farmSizeAcres: 5 });
    assert.strictEqual(areProfileFormsEqual(f1, f2), true);
    f2.farmSizeAcres = "5.5";
    assert.strictEqual(areProfileFormsEqual(f1, f2), false);
  });

  test("4. Successful profile update via farmerService persists to MongoDB and synchronizes AuthContext refreshUser (real HTTP + MongoDB)", async () => {
    const map = new Map([
      ["token", farmerToken],
      ["user", JSON.stringify({ _id: farmerUser._id.toString(), name: "Old Cached Name", role: "farmer" })],
    ]);
    const memoryStorage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };

    const sessionManager = createAuthSessionManager({
      apiUrl: API_URL,
      storage: memoryStorage,
      fetchImpl: (...args) => fetch(...args),
    });

    const editForm = {
      name: "Step 4DE2 Farmer Updated",
      phone: "+91 98111 22334",
      farmName: "Sahyadri Fresh Estate",
      location: "Kolhapur, Maharashtra",
      farmAddress: {
        street: "Survey 88",
        city: "Kolhapur",
        state: "Maharashtra",
        pincode: "416001",
      },
      farmSizeAcres: "18.75",
      primaryCrops: ["Sugarcane", "Turmeric"],
      bio: "Certified natural cultivation.",
    };

    const payload = buildProfileUpdatePayload(editForm);
    const updatedServer = await farmerService.updateMyProfile(payload, farmerToken);
    assert.strictEqual(updatedServer.name, "Step 4DE2 Farmer Updated");
    assert.strictEqual(updatedServer.farmSizeAcres, 18.75);
    assert.deepStrictEqual(updatedServer.primaryCrops, ["Sugarcane", "Turmeric"]);

    // Synchronize AuthContext session after save
    const refreshResult = await sessionManager.refreshUser();
    assert.strictEqual(refreshResult.success, true);
    assert.strictEqual(sessionManager.getState().user.name, "Step 4DE2 Farmer Updated");
    assert.strictEqual(sessionManager.getState().user.farmName, "Sahyadri Fresh Estate");
    assert.strictEqual(sessionManager.getState().user.password, undefined);
    assert.strictEqual(sessionManager.getState().user.documents, undefined);

    // Clear optional fields cleanly (zero & empty reset roundtrip)
    const clearPayload = buildProfileUpdatePayload({
      name: "Step 4DE2 Farmer Reset",
      phone: "",
      farmName: "",
      location: "",
      farmAddress: { street: "", city: "", state: "", pincode: "" },
      farmSizeAcres: "",
      primaryCrops: [],
      bio: "",
    });
    const clearedServer = await farmerService.updateMyProfile(clearPayload, farmerToken);
    assert.strictEqual(clearedServer.phone, "");
    assert.strictEqual(clearedServer.farmSizeAcres, null);
    assert.deepStrictEqual(clearedServer.primaryCrops, []);

    // FarmSize 0 roundtrip
    const zeroPayload = buildProfileUpdatePayload({
      name: "Step 4DE2 Farmer Zero",
      farmSizeAcres: "0",
    });
    const zeroServer = await farmerService.updateMyProfile(zeroPayload, farmerToken);
    assert.strictEqual(zeroServer.farmSizeAcres, 0);
  });

  test("5. API failure handling rejects invalid tokens/401 safely without mutating DB", async () => {
    await assert.rejects(
      async () => farmerService.getMyProfile("invalid.jwt.token"),
      (err) => err.response?.status === 401
    );

    await assert.rejects(
      async () => farmerService.updateMyProfile({ name: "Should Fail" }, "invalid.jwt.token"),
      (err) => err.response?.status === 401
    );
  });

  test("6. Verification status helpers match backend resolveKycStatus across all four states and pages contain ZERO mock/fake controls", () => {
    const cases = [
      [{ isVerified: false, kycStatus: "not_submitted" }, "not_submitted", "Not Submitted"],
      [{ isVerified: false, kycStatus: "pending_review" }, "pending_review", "Pending Review"],
      [{ isVerified: true, kycStatus: "verified" }, "verified", "Verified Producer"],
      [{ isVerified: true, kycStatus: "not_submitted" }, "verified", "Verified Producer"],
      [{ isVerified: false, kycStatus: "rejected" }, "rejected", "Verification Rejected"],
      [{ isVerified: false }, "not_submitted", "Not Submitted"],
      [{ isVerified: true }, "verified", "Verified Producer"],
    ];

    for (const [input, expectedStatus, expectedLabel] of cases) {
      assert.strictEqual(resolveFarmerVerificationState(input), resolveKycStatus(input));
      assert.strictEqual(resolveFarmerVerificationState(input), expectedStatus);
      const meta = getVerificationDisplayMeta(input);
      assert.strictEqual(meta.status, expectedStatus);
      assert.strictEqual(meta.label, expectedLabel);
      assert.ok(meta.headline && meta.summary && meta.guidance);
    }

    // Rejected guidance must remain neutral and advise contacting admin without inventing a reason
    const rejectedMeta = getVerificationDisplayMeta({ isVerified: false, kycStatus: "rejected" });
    assert.match(rejectedMeta.guidance, /administrator/i);

    // Inspect Profile.jsx and Verification.jsx source to verify complete removal of hardcoded mocks
    const profileSource = fs.readFileSync(path.join(FRONTENT_DIR, "Profile.jsx"), "utf8");
    const verificationSource = fs.readFileSync(path.join(FRONTENT_DIR, "Verification.jsx"), "utf8");

    for (const forbiddenMock of [
      "Green Valley Farms",
      "rajesh@farm.com",
      "#KYC-2024-8832",
      "Simulate Verified",
      "Dec 15, 2024",
      "Dec 17, 2024",
    ]) {
      assert.strictEqual(
        verificationSource.includes(forbiddenMock),
        false,
        `Verification.jsx must not contain mock/fake data: ${forbiddenMock}`
      );
      assert.strictEqual(
        profileSource.includes(forbiddenMock),
        false,
        `Profile.jsx must not contain mock/fake data: ${forbiddenMock}`
      );
    }

    // Profile.jsx must still never contain raw KYC file upload inputs (upload stays isolated in Verification.jsx)
    for (const forbiddenInProfile of ['type="file"', "type='file'"]) {
      assert.strictEqual(profileSource.includes(forbiddenInProfile), false);
    }
  });
});
