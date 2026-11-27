import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import { provisionAdmin, validatePasswordStrength, validateEmail } from "../scripts/provisionAdmin.js";

dotenv.config();

const BASE_URL = "http://127.0.0.1:5000";
const JWT_SECRET = process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe("SEC-09: Portal Role Enforcement & Safe Admin Provisioning", () => {
  const consumerCreds = {
    name: "TEST-SEC09 Consumer",
    email: "test-sec09-consumer@terrafresh.test",
    password: "TestConsumerPass123!"
  };

  const farmerCreds = {
    name: "TEST-SEC09 Farmer",
    email: "test-sec09-farmer@terrafresh.test",
    password: "TestFarmerPass123!"
  };

  const adminCreds = {
    name: "TEST-SEC09 Admin",
    email: "test-sec09-admin@terrafresh.test",
    password: "TestAdminPass123!"
  };

  // Helper to isolate test client IPs and prevent rate limiter collision
  let ipCounter = 20;
  const loginClient = (body, ip) => {
    const clientIp = ip || `203.0.113.${ipCounter++}`;
    return fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": clientIp
      },
      body: JSON.stringify(body)
    });
  };

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market");
    }

    // Clean up any stale test accounts from previous runs
    await User.deleteMany({ email: /@terrafresh\.test$/ });

    // Seed test users
    const consumerHash = await bcrypt.hash(consumerCreds.password, 10);
    const farmerHash = await bcrypt.hash(farmerCreds.password, 10);
    const adminHash = await bcrypt.hash(adminCreds.password, 10);

    await User.create([
      {
        name: consumerCreds.name,
        email: consumerCreds.email,
        password: consumerHash,
        role: "consumer",
        isActive: true,
        isVerified: true
      },
      {
        name: farmerCreds.name,
        email: farmerCreds.email,
        password: farmerHash,
        role: "farmer",
        isActive: true,
        isVerified: true
      },
      {
        name: adminCreds.name,
        email: adminCreds.email,
        password: adminHash,
        role: "admin",
        isActive: true,
        isVerified: true
      }
    ]);
  });

  after(async () => {
    await User.deleteMany({ email: /@terrafresh\.test$/ });
    await mongoose.disconnect();
  });

  // --------------------------------------------------------------------------
  // PORTAL ROLE ENFORCEMENT TESTS
  // --------------------------------------------------------------------------

  test("1. Correct Consumer portal + Consumer account succeeds (HTTP 200)", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password,
      expectedRole: "consumer"
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.user.role, "consumer");
    assert.ok(data.token, "JWT token must be returned");

    const decoded = jwt.verify(data.token, JWT_SECRET);
    assert.strictEqual(decoded.role, "consumer", "JWT claim role must match database role");
  });

  test("2. Correct Farmer portal + Farmer account succeeds (HTTP 200)", async () => {
    const res = await loginClient({
      email: farmerCreds.email,
      password: farmerCreds.password,
      expectedRole: "farmer"
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.user.role, "farmer");
    assert.ok(data.token);

    const decoded = jwt.verify(data.token, JWT_SECRET);
    assert.strictEqual(decoded.role, "farmer");
  });

  test("3. Correct Admin portal + Admin account succeeds (HTTP 200)", async () => {
    const res = await loginClient({
      email: adminCreds.email,
      password: adminCreds.password,
      expectedRole: "admin"
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.user.role, "admin");
    assert.ok(data.token);

    const decoded = jwt.verify(data.token, JWT_SECRET);
    assert.strictEqual(decoded.role, "admin");
  });

  test("4. Admin portal rejects Consumer credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password,
      expectedRole: "admin"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token, "No token should be issued on role mismatch");
    assert.match(data.message, /not authorized for the admin portal/i);
  });

  test("5. Admin portal rejects Farmer credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: farmerCreds.email,
      password: farmerCreds.password,
      expectedRole: "admin"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token);
    assert.match(data.message, /not authorized for the admin portal/i);
  });

  test("6. Consumer portal rejects Admin credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: adminCreds.email,
      password: adminCreds.password,
      expectedRole: "consumer"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token);
    assert.match(data.message, /not authorized for the consumer portal/i);
  });

  test("7. Farmer portal rejects Admin credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: adminCreds.email,
      password: adminCreds.password,
      expectedRole: "farmer"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token);
    assert.match(data.message, /not authorized for the farmer portal/i);
  });

  test("8. Farmer portal rejects Consumer credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password,
      expectedRole: "farmer"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token);
    assert.match(data.message, /not authorized for the farmer portal/i);
  });

  test("9. Consumer portal rejects Farmer credentials with HTTP 403", async () => {
    const res = await loginClient({
      email: farmerCreds.email,
      password: farmerCreds.password,
      expectedRole: "consumer"
    });

    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(!data.token);
    assert.match(data.message, /not authorized for the consumer portal/i);
  });

  test("10. Missing expectedRole is accepted for backward compatibility, returning authentic database role", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.user.role, "consumer");
    assert.ok(data.token);
  });

  test("11. Invalid expectedRole is rejected with HTTP 400", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password,
      expectedRole: "superhero"
    });

    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.match(data.message, /invalid portal role/i);
  });

  test("12. JWT claims strictly reflect database role, ignoring client privilege escalation attempts", async () => {
    const res = await loginClient({
      email: consumerCreds.email,
      password: consumerCreds.password,
      role: "admin", // Malicious client claims role is admin
      expectedRole: "consumer" // Portal is consumer
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.user.role, "consumer", "Server must report real DB role");

    const decoded = jwt.verify(data.token, JWT_SECRET);
    assert.strictEqual(decoded.role, "consumer", "JWT must encode real DB role, NOT client-supplied role");
  });

  test("13. Failed credentials on any portal return generic HTTP 401 without existence or role leaks", async () => {
    // 13a: Non-existent email on admin portal
    const res1 = await loginClient({
      email: "nonexistent-user@terrafresh.test",
      password: "SomePassword123!",
      expectedRole: "admin"
    });
    assert.strictEqual(res1.status, 401);
    const data1 = await res1.json();
    assert.strictEqual(data1.message, "Invalid email or password");

    // 13b: Wrong password for existing admin on admin portal
    const res2 = await loginClient({
      email: adminCreds.email,
      password: "WrongPassword999!",
      expectedRole: "admin"
    });
    assert.strictEqual(res2.status, 401);
    const data2 = await res2.json();
    assert.strictEqual(data2.message, "Invalid email or password");

    // Both responses are byte-identical in error message preventing email enumeration
    assert.strictEqual(data1.message, data2.message);
  });

  // --------------------------------------------------------------------------
  // SAFE ADMIN PROVISIONING TESTS
  // --------------------------------------------------------------------------

  test("14. Admin provisioning refuses to overwrite an existing admin or user", async () => {
    // 14a: Attempt to provision admin with an already-registered admin email
    await assert.rejects(
      async () => {
        await provisionAdmin({
          name: "Imposter Admin",
          email: adminCreds.email,
          password: "NewStrongPassword123!"
        });
      },
      /already exists.*refusing to overwrite/i
    );

    // 14b: Attempt to provision admin with an already-registered consumer email
    await assert.rejects(
      async () => {
        await provisionAdmin({
          name: "Imposter Consumer-to-Admin",
          email: consumerCreds.email,
          password: "NewStrongPassword123!"
        });
      },
      /already exists.*refusing to overwrite/i
    );

    // Verify existing admin password was NOT altered
    const userInDb = await User.findOne({ email: adminCreds.email });
    assert.ok(userInDb, "Existing admin must still exist");
    assert.strictEqual(userInDb.name, adminCreds.name, "Name must not be changed");
    const passwordMatch = await bcrypt.compare(adminCreds.password, userInDb.password);
    assert.strictEqual(passwordMatch, true, "Original password must remain intact");
  });

  test("15. Admin provisioning strictly enforces password policy: 9-char rejected, 10-char accepted, missing rejected, complexity enforced", async () => {
    // 15a: Exactly 9 characters with uppercase, lowercase, digit, special character -> REJECTED (< 10)
    const len9 = validatePasswordStrength("Aa1!45678");
    assert.strictEqual(len9.valid, false, "9-character password must be rejected");
    assert.match(len9.message, /at least 10 characters/i);

    // 15b: Exactly 10 characters with all required complexity -> ACCEPTED
    const len10 = validatePasswordStrength("Aa1!456789");
    assert.strictEqual(len10.valid, true, "10-character password meeting complexity must be accepted");
    assert.strictEqual(len10.message, undefined);

    // 15c: Missing / empty / non-string password -> REJECTED
    const missingUndefined = validatePasswordStrength(undefined);
    assert.strictEqual(missingUndefined.valid, false);
    assert.match(missingUndefined.message, /password is required/i);

    const missingNull = validatePasswordStrength(null);
    assert.strictEqual(missingNull.valid, false);
    assert.match(missingNull.message, /password is required/i);

    const emptyStr = validatePasswordStrength("");
    assert.strictEqual(emptyStr.valid, false);
    assert.match(emptyStr.message, /password is required/i);

    // 15d: 10+ characters but missing uppercase -> REJECTED
    const noUpper = validatePasswordStrength("lowercase123!");
    assert.strictEqual(noUpper.valid, false);
    assert.match(noUpper.message, /uppercase/i);

    // 15e: 10+ characters but missing lowercase -> REJECTED
    const noLower = validatePasswordStrength("UPPERCASE123!");
    assert.strictEqual(noLower.valid, false);
    assert.match(noLower.message, /lowercase/i);

    // 15f: 10+ characters but missing digit -> REJECTED
    const noNum = validatePasswordStrength("NoNumbersHere!");
    assert.strictEqual(noNum.valid, false);
    assert.match(noNum.message, /number/i);

    // 15g: 10+ characters but missing special character -> REJECTED
    const noSpecial = validatePasswordStrength("NoSpecialChar123");
    assert.strictEqual(noSpecial.valid, false);
    assert.match(noSpecial.message, /special character/i);

    // 15h: Programmatic provisionAdmin rejects 9-character password
    await assert.rejects(
      async () => {
        await provisionAdmin({
          name: "Boundary Admin",
          email: "boundary-admin@terrafresh.test",
          password: "Aa1!45678" // 9 chars
        });
      },
      /at least 10 characters/i
    );

    // 15i: Programmatic provisionAdmin rejects missing password
    await assert.rejects(
      async () => {
        await provisionAdmin({
          name: "No Password Admin",
          email: "no-pass-admin@terrafresh.test",
          password: ""
        });
      },
      /password is required/i
    );
  });

  test("16. Admin provisioning validates emails and rejects invalid formats", async () => {
    // 16a: Invalid email formats
    assert.strictEqual(validateEmail("not-an-email"), false);
    assert.strictEqual(validateEmail("missing@domain"), false);
    assert.strictEqual(validateEmail("@nodomain.com"), false);
    assert.strictEqual(validateEmail("spaces in@email.com"), false);
    assert.strictEqual(validateEmail(""), false);
    assert.strictEqual(validateEmail(null), false);
    assert.strictEqual(validateEmail(undefined), false);

    // 16b: Valid email format accepted
    assert.strictEqual(validateEmail("valid.admin@terrafresh.com"), true);

    // 16c: Programmatic provisionAdmin rejects invalid email
    await assert.rejects(
      async () => {
        await provisionAdmin({
          name: "Invalid Email Admin",
          email: "not-an-email",
          password: "ValidPassword123!"
        });
      },
      /invalid email address format/i
    );
  });

  test("17. Admin provisioning creates new admin non-destructively without altering unrelated collections", async () => {
    const newAdminEmail = "test-sec09-brandnew-admin@terrafresh.test";
    const newAdminPassword = "SecureProvisioned123!";

    // Capture baseline counts of other collections before provisioning
    const userCountBefore = await User.countDocuments();
    const productCountBefore = await Product.countDocuments();
    const orderCountBefore = await Order.countDocuments();

    const result = await provisionAdmin({
      name: "Brand New Administrator",
      email: newAdminEmail,
      password: newAdminPassword
    });

    assert.ok(result.success);
    assert.strictEqual(result.user.email, newAdminEmail);
    assert.strictEqual(result.user.role, "admin");

    // Verify non-destructive guarantee: exactly 1 user added, zero products or orders changed
    const userCountAfter = await User.countDocuments();
    const productCountAfter = await Product.countDocuments();
    const orderCountAfter = await Order.countDocuments();

    assert.strictEqual(userCountAfter, userCountBefore + 1, "Only 1 user document was created");
    assert.strictEqual(productCountAfter, productCountBefore, "Product collection was NOT altered");
    assert.strictEqual(orderCountAfter, orderCountBefore, "Order collection was NOT altered");

    // Verify the newly provisioned admin can successfully log in via /api/auth/login
    const loginRes = await loginClient({
      email: newAdminEmail,
      password: newAdminPassword,
      expectedRole: "admin"
    });

    assert.strictEqual(loginRes.status, 200, "Newly provisioned admin must log in cleanly");
    const loginData = await loginRes.json();
    assert.strictEqual(loginData.user.role, "admin");
    assert.ok(loginData.token);
  });

  test("18. Admin provisioning CLI strictly rejects command-line password arguments and protects secrets", () => {
    const cliScript = path.resolve(__dirname, "../scripts/provisionAdmin.js");
    const testSecret = "SuperSecretPassword123!";

    // 18a: Rejection of --password=...
    const run1 = spawnSync(process.execPath, [cliScript, `--password=${testSecret}`], { encoding: "utf8" });
    assert.strictEqual(run1.status, 1);
    const out1 = (run1.stdout || "") + (run1.stderr || "");
    assert.match(out1, /passwords cannot be passed via command-line arguments/i);
    assert.ok(!out1.includes(testSecret), "Password must never appear in CLI output/logs");

    // 18b: Rejection of -p=...
    const run2 = spawnSync(process.execPath, [cliScript, `-p=${testSecret}`], { encoding: "utf8" });
    assert.strictEqual(run2.status, 1);
    const out2 = (run2.stdout || "") + (run2.stderr || "");
    assert.match(out2, /passwords cannot be passed via command-line arguments/i);
    assert.ok(!out2.includes(testSecret), "Password must never appear in CLI output/logs");

    // 18c: Rejection of --pass=...
    const run3 = spawnSync(process.execPath, [cliScript, `--pass=${testSecret}`], { encoding: "utf8" });
    assert.strictEqual(run3.status, 1);
    const out3 = (run3.stdout || "") + (run3.stderr || "");
    assert.match(out3, /passwords cannot be passed via command-line arguments/i);
    assert.ok(!out3.includes(testSecret), "Password must never appear in CLI output/logs");

    // 18d: Rejection of -password=...
    const run4 = spawnSync(process.execPath, [cliScript, `-password=${testSecret}`], { encoding: "utf8" });
    assert.strictEqual(run4.status, 1);
    const out4 = (run4.stdout || "") + (run4.stderr || "");
    assert.match(out4, /passwords cannot be passed via command-line arguments/i);
    assert.ok(!out4.includes(testSecret), "Password must never appear in CLI output/logs");
  });
});
