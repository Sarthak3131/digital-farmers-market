import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";
import KycCleanupTask from "../models/KycCleanupTask.js";
import adminRoutes from "../routes/adminRoutes.js";
import farmerRoutes from "../routes/farmerRoutes.js";
import mongoSanitize from "../middleware/mongoSanitize.js";
import { notFound, errorHandler } from "../middleware/errorMiddleware.js";
import { resetAllRateLimiters } from "../middleware/rateLimiter.js";
import { assertProductionReplicaSetTopology } from "../config/validateEnv.js";
import { createGracefulShutdownHandler } from "../utils/gracefulShutdown.js";
import { isTransactionSupportedTopology } from "../controllers/orderController.js";
import {
  executeSafeFarmerDeletion,
  executeKycReviewDecision,
  finalizeCleanupTaskState,
  recoverPendingKycCleanupTasks,
  runBoundedKycCleanupRecovery,
  getKycCleanupOperationalStatus,
  getKycCleanupOperationalStatusWithCounts,
  createKycCleanupWorker,
  beginKycCleanupShutdown,
  resetKycCleanupShutdownState,
  waitForActiveKycCleanupSweep,
} from "../controllers/adminKycController.js";
import {
  setKycStorageAdapterForTests,
  resetKycStorageAdapterForTests,
} from "../services/s3KycStorage.js";

dotenv.config();

const JWT_SECRET =
  process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production";

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });

const resolveMongodBinary = () => {
  if (process.env.MONGOD_BIN && fs.existsSync(process.env.MONGOD_BIN)) {
    return process.env.MONGOD_BIN;
  }
  const baseWin = "C:\\Program Files\\MongoDB\\Server";
  if (fs.existsSync(baseWin)) {
    const versions = fs.readdirSync(baseWin).sort().reverse();
    for (const v of versions) {
      const candidate = path.join(baseWin, v, "bin", "mongod.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "mongod";
};

const waitForMongodReady = (mongodProc, label) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Timed out waiting for ${label} mongod`)),
      25000
    );
    mongodProc.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("Waiting for connections")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    mongodProc.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    mongodProc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`${label} mongod exited prematurely with code ${code}`));
    });
  });

const startIsolatedTestNode = async ({ replicaSet = false, dbName, prefix }) => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  const dbPort = await getFreePort();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const mongodBin = resolveMongodBinary();
  const args = ["--port", String(dbPort), "--dbpath", dbDir, "--bind_ip", "127.0.0.1"];
  const rsName = "e5bTestRs";
  if (replicaSet) {
    args.push("--replSet", rsName);
  }

  const mongodProc = spawn(mongodBin, args, { stdio: ["ignore", "pipe", "pipe"] });
  let httpServer = null;
  const cleanupOnFailure = async () => {
    try {
      if (httpServer) await new Promise((r) => httpServer.close(r));
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => null);
      if (mongodProc && mongodProc.exitCode === null) {
        mongodProc.kill("SIGTERM");
        await new Promise((r) => mongodProc.once("exit", r));
      }
      if (dbDir && fs.existsSync(dbDir)) {
        fs.rmSync(dbDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup errors
    }
  };

  try {
    await waitForMongodReady(mongodProc, replicaSet ? "replica-set" : "standalone");

    if (replicaSet) {
      const initConn = await mongoose
        .createConnection(`mongodb://127.0.0.1:${dbPort}/admin`, {
          directConnection: true,
        })
        .asPromise();
      try {
        await initConn.db.admin().command({
          replSetInitiate: {
            _id: rsName,
            members: [{ _id: 0, host: `127.0.0.1:${dbPort}` }],
          },
        });
      } catch (initErr) {
        if (!String(initErr.message).includes("already initialized")) {
          throw initErr;
        }
      }

      const deadline = Date.now() + 20000;
      let isPrimary = false;
      while (Date.now() < deadline) {
        const hello = await initConn.db.admin().command({ hello: 1 });
        if (hello.isWritablePrimary) {
          isPrimary = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      await initConn.close();
      if (!isPrimary) {
        throw new Error("Isolated replica-set primary did not become writable in time.");
      }
    }

    const uri = replicaSet
      ? `mongodb://127.0.0.1:${dbPort}/${dbName}?replicaSet=${rsName}`
      : `mongodb://127.0.0.1:${dbPort}/${dbName}`;

    await mongoose.connect(uri);
    await KycApplication.createIndexes();
    await KycCleanupTask.createIndexes();

    const app = express();
    app.use(express.json());
    app.use(mongoSanitize());
    app.get("/api/health", async (req, res) => {
      const kycCleanupRecovery = await getKycCleanupOperationalStatusWithCounts();
      const isDegraded =
        kycCleanupRecovery.status === "degraded" ||
        kycCleanupRecovery.status === "timed_out" ||
        kycCleanupRecovery.status === "unavailable";
      res.json({
        status: isDegraded ? "degraded" : "healthy",
        database: "connected",
        transactionsSupported: isTransactionSupportedTopology(),
        kycCleanupRecovery,
      });
    });
    app.use("/api/admin", adminRoutes);
    app.use("/api/farmer", farmerRoutes);
    app.use(notFound);
    app.use(errorHandler);

    const httpPort = await getFreePort();
    httpServer = app.listen(httpPort, "127.0.0.1");
    await new Promise((resolve) => httpServer.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${httpPort}`;

    const stop = async () => {
      resetKycStorageAdapterForTests();
      if (httpServer) {
        await new Promise((resolve) => httpServer.close(resolve));
      }
      if (mongoose.connection.readyState !== 0) {
        await mongoose.connection.dropDatabase().catch(() => null);
        await mongoose.disconnect();
      }
      if (mongodProc && mongodProc.exitCode === null) {
        mongodProc.kill("SIGTERM");
        await new Promise((resolve) => mongodProc.once("exit", resolve));
      }
      if (dbDir && fs.existsSync(dbDir)) {
        fs.rmSync(dbDir, { recursive: true, force: true });
      }
    };

    return { app, httpServer, baseUrl, dbPort, stop };
  } catch (setupErr) {
    await cleanupOnFailure();
    throw setupErr;
  }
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

const seedAdmin = async (email = "e5b_admin@test.com") => {
  const hashedPassword = await bcrypt.hash("TestPass123!", 10);
  const adminUser = await User.create({
    name: "E5B Admin",
    email,
    password: hashedPassword,
    role: "admin",
    isVerified: true,
    isActive: true,
  });
  const adminToken = jwt.sign({ id: adminUser._id, role: "admin" }, JWT_SECRET, {
    expiresIn: "1h",
  });
  return { adminUser, adminToken, hashedPassword };
};

const createFarmerWithKyc = async ({
  hashedPassword,
  email,
  name = "KYC Farmer",
  status = "pending_review",
  keys = [],
}) => {
  const farmer = await User.create({
    name,
    email,
    password: hashedPassword,
    role: "farmer",
    isVerified: status === "verified",
    kycStatus: status,
    isActive: true,
  });
  const docEntries = (keys.length ? keys : [`kyc/${farmer._id}/identity.pdf`]).map(
    (key, idx) => ({
      docType: idx === 0 ? "identity_proof" : "land_record",
      storageKey: key,
      originalName: `doc_${idx}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 1024,
      isActive: true,
      storageDeleted: false,
    })
  );
  const app = await KycApplication.create({
    farmer: farmer._id,
    status,
    applicantDetails: { fullName: name, phone: "+91 98765 00100" },
    documents: docEntries,
  });
  return { farmer, app, keys: docEntries.map((d) => d.storageKey) };
};

const VALID_PDF_BUFFER = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF");

const buildMultipartKycForm = ({
  fileBuffer = VALID_PDF_BUFFER,
  filename = "kyc-doc.pdf",
  mimeType = "application/pdf",
  fields = {},
} = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      form.append(k, String(v));
    }
  }
  const blob = new Blob([fileBuffer], { type: mimeType });
  form.append("document", blob, filename);
  return form;
};

// ============================================================================
// PART A — ISOLATED REPLICA-SET SUITE (Tests 1–8, 11A, 12–15A)
// ============================================================================

describe("PHASE 8C STEP 4D-E5B (Replica Set): Crash-Safe Outbox Deletion, Lease Recovery & Concurrency", () => {
  let ctx;
  let adminUser;
  let adminToken;
  let hashedPassword;
  let s3DeletedKeys;
  let failingKeys;
  let s3DelayMs;

  before(async () => {
    ctx = await startIsolatedTestNode({
      replicaSet: true,
      dbName: "terrafresh_e5b_rs_test",
      prefix: "terrafresh-e5b-rs-",
    });
    assert.strictEqual(
      isTransactionSupportedTopology(),
      true,
      "Replica Set suite MUST run on transaction-supported topology"
    );
    ({ adminUser, adminToken, hashedPassword } = await seedAdmin("e5b_rs_admin@test.com"));
  });

  beforeEach(async () => {
    resetAllRateLimiters();
    await KycApplication.deleteMany({});
    await KycCleanupTask.deleteMany({});
    await User.deleteMany({ _id: { $ne: adminUser._id } });

    s3DeletedKeys = [];
    failingKeys = new Set();
    s3DelayMs = 0;

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => ({ key }),
      createPresignedDownloadUrl: async ({ key }) => ({
        url: `https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/${encodeURIComponent(
          key
        )}?X-Amz-Expires=90&X-Amz-Signature=e5btest`,
        expiresInSeconds: 90,
      }),
      deletePrivateObject: async ({ key }) => {
        if (s3DelayMs > 0) {
          await new Promise((r) => setTimeout(r, s3DelayMs));
        }
        if (failingKeys.has(key)) {
          throw new Error(`Simulated S3 outage for ${key}`);
        }
        s3DeletedKeys.push(key);
      },
    });
  });

  after(async () => {
    await ctx?.stop();
  });

  test("1. Replica Set DB failure aborts atomically: 0 S3 deletes, surviving User & KycApplication intact, 0 cleanup tasks", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_dbfail@test.com",
      name: "RS DB Fail Farmer",
    });

    const delResult = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer,
      deps: {
        deleteApplicationFn: async () => {
          throw new Error("Simulated Replica Set DB failure during application deletion");
        },
      },
    });

    assert.strictEqual(delResult.statusCode, 500);
    assert.deepStrictEqual(s3DeletedKeys, []);

    const survivingUser = await User.findById(farmer._id).lean();
    assert.ok(survivingUser);
    assert.strictEqual(survivingUser.deletionStatus, "active");

    const survivingApp = await KycApplication.findById(app._id).lean();
    assert.ok(survivingApp);
    assert.strictEqual(survivingApp.documents[0].storageKey, keys[0]);
    assert.strictEqual(survivingApp.documents[0].storageDeleted, false);

    assert.strictEqual(await KycCleanupTask.countDocuments({ farmerId: farmer._id }), 0);
  });

  test("2. Replica Set outbox commits DB deletion + KycCleanupTask BEFORE the first S3 deletion runs", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_order@test.com",
      name: "RS Outbox Order Farmer",
      keys: ["kyc/order-test/doc1.pdf", "kyc/order-test/doc2.pdf"],
    });

    let dbStateAtFirstS3Call = null;

    const delResult = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer,
      deps: {
        storage: {
          deletePrivateObject: async ({ key }) => {
            if (!dbStateAtFirstS3Call) {
              dbStateAtFirstS3Call = {
                userExists: Boolean(await User.findById(farmer._id).lean()),
                appExists: Boolean(await KycApplication.findById(app._id).lean()),
                task: await KycCleanupTask.findOne({ farmerId: farmer._id }).lean(),
              };
            }
            s3DeletedKeys.push(key);
          },
        },
      },
    });

    assert.strictEqual(delResult.statusCode, 200);
    assert.strictEqual(delResult.body?.kycCleanup, undefined);
    assert.strictEqual(delResult.payload.kycCleanup.status, "completed");
    assert.deepStrictEqual(s3DeletedKeys.sort(), keys.sort());

    // Prove DB deletions and task persistence were committed BEFORE first S3 delete fired
    assert.ok(dbStateAtFirstS3Call);
    assert.strictEqual(dbStateAtFirstS3Call.userExists, false);
    assert.strictEqual(dbStateAtFirstS3Call.appExists, false);
    assert.ok(dbStateAtFirstS3Call.task);
    assert.strictEqual(dbStateAtFirstS3Call.task.status, "in_progress");
    assert.ok(dbStateAtFirstS3Call.task.claimToken);

    const completedTask = await KycCleanupTask.findOne({ farmerId: farmer._id }).lean();
    assert.strictEqual(completedTask.status, "completed");
    assert.strictEqual(completedTask.claimToken, null);
    assert.strictEqual(completedTask.claimExpiresAt, null);
    assert.ok(completedTask.documents.every((d) => d.storageDeleted && d.storageKey === ""));
  });

  test("3. Post-commit S3 outage removes DB records, keeps failed task cleanly without leaking keys, and recovers on retry endpoint", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_s3fail@test.com",
      name: "RS S3 Outage Farmer",
      keys: [
        "kyc/s3-outage-secret/doc-ok.pdf",
        "kyc/s3-outage-secret/doc-broken.pdf",
      ],
    });
    failingKeys.add(keys[1]);

    const res = await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.kycCleanup.status, "pending_retry");
    assert.strictEqual(res.body.kycCleanup.deletedDocuments, 1);
    assert.strictEqual(res.body.kycCleanup.pendingDocuments, 1);
    assert.strictEqual(JSON.stringify(res.body).includes(keys[1]), false);

    assert.strictEqual(await User.findById(farmer._id), null);
    assert.strictEqual(await KycApplication.findById(app._id), null);

    const taskBeforeRetry = await KycCleanupTask.findById(res.body.kycCleanup.taskId).lean();
    assert.strictEqual(taskBeforeRetry.status, "failed");
    assert.strictEqual(taskBeforeRetry.claimToken, null);
    assert.strictEqual(taskBeforeRetry.documents.length, 1);
    assert.strictEqual(taskBeforeRetry.documents[0].storageKey, keys[1]);

    failingKeys.clear();
    const retryRes = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", adminToken, {});
    assert.strictEqual(retryRes.status, 200);
    assert.strictEqual(retryRes.body.attempted, 1);
    assert.strictEqual(retryRes.body.completed, 1);
    assert.strictEqual(retryRes.body.failed, 0);
    assert.ok(s3DeletedKeys.includes(keys[1]));

    const taskAfterRetry = await KycCleanupTask.findById(res.body.kycCleanup.taskId).lean();
    assert.strictEqual(taskAfterRetry.status, "completed");
    assert.strictEqual(taskAfterRetry.documents[0].storageKey, "");
    assert.strictEqual(taskAfterRetry.documents[0].storageDeleted, true);
  });

  test("4. H2: Expired and null-lease stranded in_progress tasks reclaim safely while fresh leases stay protected", async () => {
    const expiredKey = "kyc/stranded/expired-lease.pdf";
    const legacyNullKey = "kyc/stranded/legacy-null-lease.pdf";
    const activeLeaseKey = "kyc/stranded/active-lease.pdf";

    const past = new Date(Date.now() - 120_000);
    const future = new Date(Date.now() + 120_000);

    const expiredTask = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "in_progress",
      claimToken: crypto.randomUUID(),
      claimExpiresAt: past,
      attemptCount: 1,
      documents: [{ docType: "identity_proof", storageKey: expiredKey, storageDeleted: false }],
    });

    const legacyNullTask = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "in_progress",
      claimToken: null,
      claimExpiresAt: null,
      attemptCount: 1,
      documents: [{ docType: "land_record", storageKey: legacyNullKey, storageDeleted: false }],
    });

    const activeTask = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "in_progress",
      claimToken: "active-worker-token",
      claimExpiresAt: future,
      attemptCount: 1,
      documents: [{ docType: "pan_card", storageKey: activeLeaseKey, storageDeleted: false }],
    });

    const summary = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(summary.attempted, 2);
    assert.strictEqual(summary.completed, 2);
    assert.strictEqual(summary.failed, 0);
    assert.deepStrictEqual(s3DeletedKeys.sort(), [expiredKey, legacyNullKey].sort());
    assert.strictEqual(s3DeletedKeys.includes(activeLeaseKey), false);

    const reloadedExpired = await KycCleanupTask.findById(expiredTask._id).lean();
    assert.strictEqual(reloadedExpired.status, "completed");
    assert.strictEqual(reloadedExpired.attemptCount, 2);
    assert.strictEqual(reloadedExpired.claimToken, null);

    const reloadedLegacy = await KycCleanupTask.findById(legacyNullTask._id).lean();
    assert.strictEqual(reloadedLegacy.status, "completed");
    assert.strictEqual(reloadedLegacy.attemptCount, 2);

    const reloadedActive = await KycCleanupTask.findById(activeTask._id).lean();
    assert.strictEqual(reloadedActive.status, "in_progress");
    assert.strictEqual(reloadedActive.claimToken, "active-worker-token");
  });

  test("5. H2: Stale worker holding old claimToken cannot overwrite task after Worker B reclaims expired lease", async () => {
    const staleToken = "worker-a-stale-token";
    const key = "kyc/race-lease/doc.pdf";

    const task = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "in_progress",
      claimToken: staleToken,
      claimExpiresAt: new Date(Date.now() - 5000),
      attemptCount: 1,
      documents: [{ docType: "identity_proof", storageKey: key, storageDeleted: false }],
    });

    // Worker B reclaims the expired task and completes it
    const workerBRes = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(workerBRes.completed, 1);

    // Slow Worker A wakes up and attempts to finalize with its stale claimToken marking failure
    const staleFinalizeRes = await finalizeCleanupTaskState({
      cleanupTaskId: task._id,
      claimToken: staleToken,
      entryResults: [{ docType: "identity_proof", storageKey: key, storageDeleted: false, lastError: "stale fail" }],
      deletedCount: 0,
      failedCount: 1,
    });
    assert.strictEqual(staleFinalizeRes, null);

    const persisted = await KycCleanupTask.findById(task._id).lean();
    assert.strictEqual(persisted.status, "completed");
    assert.strictEqual(persisted.documents[0].storageDeleted, true);
    assert.strictEqual(persisted.documents[0].storageKey, "");
  });

  test("6. H2: Bounded startup recovery recovers crashed pending task & aborts cleanly within timeout budget", async () => {
    const { farmer, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_bootcrash@test.com",
      name: "Boot Crash Farmer",
      keys: ["kyc/boot-crash/doc.pdf"],
    });

    // Simulate process crash right after DB transaction committed pending task (before S3 cleanup)
    await assert.rejects(
      executeSafeFarmerDeletion({
        adminId: adminUser._id,
        targetUser: farmer,
        deps: {
          afterDbCommitFn: async () => {
            throw new Error("Simulated SIGKILL right after DB commit");
          },
        },
      }),
      /Simulated SIGKILL/
    );

    assert.strictEqual(s3DeletedKeys.length, 0);
    const pendingTask = await KycCleanupTask.findOne({ farmerId: farmer._id }).lean();
    assert.strictEqual(pendingTask.status, "pending");

    const bootSummary = await runBoundedKycCleanupRecovery({ timeoutMs: 2000 });
    assert.strictEqual(bootSummary.timedOut, false);
    assert.strictEqual(bootSummary.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, keys);
    assert.strictEqual(getKycCleanupOperationalStatus().lastStatus, "ok");

    // Verify bounded timeout when storage hangs
    s3DelayMs = 250;
    await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "pending",
      documents: [{ docType: "identity_proof", storageKey: "kyc/hang/doc.pdf", storageDeleted: false }],
    });

    const startedAt = Date.now();
    const timeoutSummary = await runBoundedKycCleanupRecovery({ timeoutMs: 70 });
    const elapsed = Date.now() - startedAt;
    assert.strictEqual(timeoutSummary.timedOut, true);
    assert.ok(elapsed < 500, `Bounded startup recovery took too long (${elapsed}ms)`);
    assert.strictEqual(getKycCleanupOperationalStatus().lastStatus, "timed_out");
    await timeoutSummary.backgroundPromise?.catch(() => null);
  });

  test("7. M1: Concurrent duplicate DELETE requests on same farmer yield one 200, one deterministic 404 (never 500), 1 S3 delete, 1 task", async () => {
    const { farmer, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_dupdel@test.com",
      name: "Concurrent Dup Farmer",
    });

    const [r1, r2] = await Promise.all([
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepStrictEqual(statuses, [200, 404]);
    assert.strictEqual(r1.status === 500 || r2.status === 500, false);
    assert.deepStrictEqual(s3DeletedKeys, keys);
    assert.strictEqual(await KycCleanupTask.countDocuments({ farmerId: farmer._id }), 1);

    // Partial unique index enforces at most one active task per farmerId
    const raceFarmerId = new mongoose.Types.ObjectId();
    await KycCleanupTask.create({
      farmerId: raceFarmerId,
      status: "pending",
      documents: [{ docType: "identity_proof", storageKey: "kyc/uniq/a.pdf" }],
    });
    await assert.rejects(
      KycCleanupTask.create({
        farmerId: raceFarmerId,
        status: "failed",
        documents: [{ docType: "identity_proof", storageKey: "kyc/uniq/b.pdf" }],
      }),
      (err) => err?.code === 11000
    );
  });

  test("8. Authorization guards (self-delete 400, admin-delete 403, invalid ID 400) & concurrent consumer delete 200+404 preserved", async () => {
    const secondAdmin = await User.create({
      name: "Second Admin",
      email: "e5b_admin2@test.com",
      password: hashedPassword,
      role: "admin",
      isActive: true,
    });
    const consumer = await User.create({
      name: "Consumer User",
      email: "e5b_consumer@test.com",
      password: hashedPassword,
      role: "consumer",
      isActive: true,
    });

    const badIdRes = await apiCall(ctx.baseUrl, "DELETE", "/api/admin/users/not-an-id", adminToken);
    assert.strictEqual(badIdRes.status, 400);

    const selfDelRes = await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${adminUser._id}`, adminToken);
    assert.strictEqual(selfDelRes.status, 400);

    const otherAdminDelRes = await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${secondAdmin._id}`, adminToken);
    assert.strictEqual(otherAdminDelRes.status, 403);

    const [c1, c2] = await Promise.all([
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${consumer._id}`, adminToken),
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${consumer._id}`, adminToken),
    ]);
    assert.deepStrictEqual([c1.status, c2.status].sort((a, b) => a - b), [200, 404]);

    // Unauthorized/non-admin callers cannot trigger cleanup retry endpoint
    const unauthRetry = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", null, {});
    assert.strictEqual(unauthRetry.status, 401);
    const nonAdminFarmer = await User.create({
      name: "Retry Guard Farmer",
      email: "e5b_retryguard@test.com",
      password: hashedPassword,
      role: "farmer",
      isActive: true,
    });
    const nonAdminToken = jwt.sign({ id: nonAdminFarmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const farmerRetry = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", nonAdminToken, {});
    assert.strictEqual(farmerRetry.status, 403);
  });

  test("11A. Replica Set: Concurrent KYC approve vs Farmer DELETE leaves zero orphans or unverified/verified dangling state", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_reviewrace@test.com",
      name: "RS Review Race Farmer",
    });

    const [approveRes, deleteRes] = await Promise.all([
      apiCall(ctx.baseUrl, "PUT", `/api/admin/kyc/${app._id}/approve`, adminToken, {}),
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
    ]);

    assert.strictEqual(deleteRes.status, 200);
    assert.ok([200, 404, 409, 500].includes(approveRes.status));
    assert.strictEqual(await User.findById(farmer._id), null);
    assert.strictEqual(await KycApplication.findById(app._id), null);
    assert.deepStrictEqual(s3DeletedKeys, keys);
  });

  test("12. Redaction & Health: Storage keys/credentials stay redacted and /api/health reports degraded until retried", async () => {
    const secretKey = "kyc/super-secret-farmer-id/aadhaar-private-key-999.pdf";
    const { farmer } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_redact@test.com",
      name: "Redact Check Farmer",
      keys: [secretKey],
    });

    setKycStorageAdapterForTests({
      deletePrivateObject: async () => {
        throw new Error(`Signature failure for https://s3.amazonaws.com/${secretKey}?X-Amz-Credential=AKIATEST`);
      },
    });

    const origErr = console.error;
    const logs = [];
    console.error = (...args) => logs.push(JSON.stringify(args));
    let res;
    try {
      res = await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    } finally {
      console.error = origErr;
    }

    assert.strictEqual(res.status, 200);
    assert.strictEqual(JSON.stringify(res.body).includes(secretKey), false);
    assert.strictEqual(JSON.stringify(res.body).includes("AKIATEST"), false);
    assert.strictEqual(logs.some((line) => line.includes(secretKey)), false);
    assert.strictEqual(logs.some((line) => line.includes("s3.amazonaws.com")), false);

    // Inline failure must mark /api/health degraded immediately (never healthy)
    const healthDegraded = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthDegraded.status, 200);
    assert.strictEqual(healthDegraded.body.status, "degraded");
    assert.strictEqual(healthDegraded.body.kycCleanupRecovery.status, "degraded");
    assert.strictEqual(healthDegraded.body.kycCleanupRecovery.failedTaskCount, 1);
    assert.strictEqual(healthDegraded.body.kycCleanupRecovery.unresolvedTaskCount, 1);
    assert.strictEqual(JSON.stringify(healthDegraded.body).includes(secretKey), false);

    // Restore S3 and recover -> health returns to healthy
    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });
    const retryRes = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", adminToken, {});
    assert.strictEqual(retryRes.status, 200);
    assert.strictEqual(retryRes.body.completed, 1);

    const healthHealthy = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthHealthy.status, 200);
    assert.strictEqual(healthHealthy.body.status, "healthy");
    assert.strictEqual(healthHealthy.body.kycCleanupRecovery.status, "healthy");
    assert.strictEqual(healthHealthy.body.kycCleanupRecovery.unresolvedTaskCount, 0);
  });

  test("13. E5D-C: Two independent cleanup worker instances compete; Worker A halts BEFORE deleting S3 objects once Worker B reclaims lease", async () => {
    const keys = [
      "kyc/multi-worker/doc1.pdf",
      "kyc/multi-worker/doc2.pdf",
      "kyc/multi-worker/doc3.pdf",
    ];
    const task = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      scope: "farmer_deletion",
      status: "pending",
      documents: keys.map((key) => ({
        docType: "identity_proof",
        storageKey: key,
        storageDeleted: false,
      })),
    });

    const deletedByWorker = { A: [], B: [] };
    const workerA = createKycCleanupWorker({ updateGlobalOperationalState: false });
    const workerB = createKycCleanupWorker({ updateGlobalOperationalState: false });

    const makeWorkerStorage = (name) => ({
      deletePrivateObject: async ({ key }) => {
        deletedByWorker[name].push(key);
      },
    });

    const summaryA = await workerA.recoverPendingKycCleanupTasks({
      limit: 5,
      leaseMs: 60,
      storage: makeWorkerStorage("A"),
      _afterDeleteOneEntryHook: async ({ index }) => {
        if (index === 0) {
          // Wait past Worker A's 60ms lease, then let independent Worker B reclaim and finish remaining docs
          await new Promise((r) => setTimeout(r, 85));
          const summaryB = await workerB.recoverPendingKycCleanupTasks({
            limit: 5,
            leaseMs: 5000,
            storage: makeWorkerStorage("B"),
          });
          assert.strictEqual(summaryB.completed, 1);
        }
      },
    });

    // Worker A deleted doc1 cleanly, checkpointed it, then lost lease BEFORE touching doc2/doc3!
    assert.deepStrictEqual(deletedByWorker.A, ["kyc/multi-worker/doc1.pdf"]);
    assert.deepStrictEqual(deletedByWorker.B, [
      "kyc/multi-worker/doc2.pdf",
      "kyc/multi-worker/doc3.pdf",
    ]);
    assert.strictEqual(summaryA.completed, 0);
    assert.strictEqual(summaryA.failed, 0);

    const finalTask = await KycCleanupTask.findById(task._id).lean();
    assert.strictEqual(finalTask.status, "completed");
    assert.strictEqual(finalTask.attemptCount, 2);
    assert.strictEqual(finalTask.claimToken, null);
    assert.ok(finalTask.documents.every((d) => d.storageDeleted && d.storageKey === ""));
  });

  test("14. E5D-D: Graceful shutdown aborts multi-doc HTTP cleanup cleanly, blocks new recovery runs, and honors grace contract", async () => {
    const keys = ["kyc/shutdown-test/doc1.pdf", "kyc/shutdown-test/doc2.pdf"];
    const { farmer } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_rs_shutdown@test.com",
      name: "Shutdown Test Farmer",
      keys,
    });

    const abortedSignals = [];
    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key, signal }) => {
        if (key === keys[0]) {
          s3DeletedKeys.push(key);
          return;
        }
        await new Promise((resolve, reject) => {
          if (signal?.aborted) {
            abortedSignals.push(key);
            return reject(new Error("Aborted before start"));
          }
          const timer = setTimeout(() => {
            s3DeletedKeys.push(key);
            resolve();
          }, 1500);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            abortedSignals.push(key);
            reject(new Error("Simulated AbortSignal cancellation"));
          });
        });
      },
    });

    try {
      const delPromise = apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
      // Allow HTTP delete transaction + doc1 to reach doc2
      await new Promise((r) => setTimeout(r, 80));

      beginKycCleanupShutdown();
      const waitRes = await waitForActiveKycCleanupSweep(2000);
      assert.strictEqual(waitRes.waited, true);
      assert.strictEqual(waitRes.completed, true);
      assert.strictEqual(waitRes.timedOut, false);

      const delRes = await delPromise;
      assert.strictEqual(delRes.status, 200);
      assert.strictEqual(delRes.body.kycCleanup.status, "pending_retry");
      assert.deepStrictEqual(s3DeletedKeys, [keys[0]]);
      assert.deepStrictEqual(abortedSignals, [keys[1]]);

      // New recovery work & retry endpoint are blocked while shutting down
      const sweepWhileShuttingDown = await recoverPendingKycCleanupTasks({ limit: 5 });
      assert.strictEqual(sweepWhileShuttingDown.skipped, true);
      assert.strictEqual(sweepWhileShuttingDown.reason, "shutting_down");

      const retryWhileShuttingDown = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", adminToken, {});
      assert.strictEqual(retryWhileShuttingDown.status, 503);
    } finally {
      resetKycCleanupShutdownState();
    }

    // After restart (shutdown state cleared), retry completes remaining doc2 cleanly
    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });
    const recoverAfterRestart = await apiCall(ctx.baseUrl, "POST", "/api/admin/kyc/cleanup/retry", adminToken, {});
    assert.strictEqual(recoverAfterRestart.status, 200);
    assert.strictEqual(recoverAfterRestart.body.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, keys);
  });

  test("15A. E5D-B (Replica Set): Concurrent KYC upload vs farmer DELETE rejects upload cleanly, cleans S3, and retries failed S3 compensations safely", async () => {
    const farmer = await User.create({
      name: "Upload Delete Race Farmer",
      email: "e5b_rs_uploadrace@test.com",
      password: hashedPassword,
      phone: "+91 98765 00201",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const farmerToken = jwt.sign({ id: farmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    let uploadedKey = null;
    let releaseUploadBarrier = null;
    const uploadInProgressPromise = new Promise((resolve) => {
      releaseUploadBarrier = resolve;
    });
    let markUploadStarted = null;
    const uploadStartedPromise = new Promise((resolve) => {
      markUploadStarted = resolve;
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        uploadedKey = key;
        markUploadStarted();
        await uploadInProgressPromise;
        return { key };
      },
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });

    const uploadPromise = fetch(`${ctx.baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerToken}` },
      body: buildMultipartKycForm({
        fields: { docType: "identity_proof", fullName: "Upload Delete Race Farmer", phone: "+91 98765 00201" },
      }),
    });

    await uploadStartedPromise;
    // Admin deletes farmer while farmer's KYC S3 upload is mid-flight after auth!
    const deleteRes = await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken);
    assert.strictEqual(deleteRes.status, 200);
    releaseUploadBarrier();

    const uploadRes = await uploadPromise;
    assert.strictEqual(uploadRes.status, 409);
    assert.ok(uploadedKey);
    assert.ok(s3DeletedKeys.includes(uploadedKey), "Compensating S3 delete MUST remove aborted upload");
    assert.strictEqual(await KycApplication.countDocuments({ farmer: farmer._id }), 0);

    // Part B: If compensating S3 delete fails after rejected upload, a durable orphaned_upload cleanup task is recorded & recovered
    const farmer2 = await User.create({
      name: "Orphan Retry Farmer",
      email: "e5b_rs_orphanretry@test.com",
      password: hashedPassword,
      phone: "+91 98765 00202",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const farmer2Token = jwt.sign({ id: farmer2._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    let orphanKey = null;
    let releaseB = null;
    const barrierB = new Promise((r) => {
      releaseB = r;
    });
    let startedB = null;
    const startedPromiseB = new Promise((r) => {
      startedB = r;
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        orphanKey = key;
        startedB();
        await barrierB;
        return { key };
      },
      deletePrivateObject: async () => {
        throw new Error("Simulated compensating S3 outage");
      },
    });

    const upload2Promise = fetch(`${ctx.baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmer2Token}` },
      body: buildMultipartKycForm({
        fields: { docType: "pan_card", fullName: "Orphan Retry Farmer", phone: "+91 98765 00202" },
      }),
    });
    await startedPromiseB;
    await apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer2._id}`, adminToken);
    releaseB();

    const upload2Res = await upload2Promise;
    assert.strictEqual(upload2Res.status, 409);

    const orphanTask = await KycCleanupTask.findOne({
      farmerId: farmer2._id,
      scope: "orphaned_upload",
    }).lean();
    assert.ok(orphanTask);
    assert.strictEqual(orphanTask.status, "failed");
    assert.strictEqual(orphanTask.documents[0].storageKey, orphanKey);

    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });
    const recoverOrphan = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(recoverOrphan.completed, 1);
    assert.ok(s3DeletedKeys.includes(orphanKey));
  });

  test("19. E5F-2: orphaned_upload referencing an active KycApplication defers cleanly without degrading health and deletes S3 once unreferenced", async () => {
    const activeKey = "kyc/e5f-defer/active-doc.pdf";
    const { farmer, app } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5f_rs_defer@test.com",
      name: "Defer Guard Farmer",
      keys: [activeKey],
    });

    const orphanTask = await KycCleanupTask.create({
      farmerId: farmer._id,
      applicationId: app._id,
      scope: "orphaned_upload",
      status: "failed",
      documents: [
        {
          docType: "identity_proof",
          storageKey: activeKey,
          storageDeleted: false,
        },
      ],
    });

    // Sweep 1: Key is actively referenced -> S3 MUST NOT delete, task moves to `deferred`, health stays `healthy`
    const res1 = await recoverPendingKycCleanupTasks({ limit: 10, deferMs: 120 });
    assert.strictEqual(res1.deferred, 1);
    assert.strictEqual(res1.failed, 0);
    assert.strictEqual(s3DeletedKeys.length, 0);

    const deferredDoc = await KycCleanupTask.findById(orphanTask._id).lean();
    assert.strictEqual(deferredDoc.status, "deferred");
    assert.ok(deferredDoc.nextRetryAt);
    assert.strictEqual(deferredDoc.documents[0].storageKey, activeKey);

    const healthDuringDefer = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthDuringDefer.status, 200);
    assert.strictEqual(healthDuringDefer.body.status, "healthy");
    assert.strictEqual(healthDuringDefer.body.kycCleanupRecovery.status, "healthy");
    assert.strictEqual(healthDuringDefer.body.kycCleanupRecovery.deferredTaskCount, 1);
    assert.strictEqual(healthDuringDefer.body.kycCleanupRecovery.failedTaskCount, 0);
    assert.strictEqual(healthDuringDefer.body.kycCleanupRecovery.unresolvedTaskCount, 0);

    // Immediate sweep before nextRetryAt skips deferred task (avoids continuous retry loop)
    const immediateRes = await recoverPendingKycCleanupTasks({ limit: 10, deferMs: 120 });
    assert.strictEqual(immediateRes.attempted, 0);
    assert.strictEqual(s3DeletedKeys.length, 0);

    // Remove the active KycApplication reference, wait past deferMs, and sweep again -> S3 deletes and completes!
    await KycApplication.deleteOne({ _id: app._id });
    await new Promise((r) => setTimeout(r, 140));

    const res2 = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(res2.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, [activeKey]);

    const completedDoc = await KycCleanupTask.findById(orphanTask._id).lean();
    assert.strictEqual(completedDoc.status, "completed");
    assert.strictEqual(completedDoc.documents[0].storageKey, "");
    assert.strictEqual(completedDoc.documents[0].storageDeleted, true);
  });

  test("20. E5F-3: Periodic recovery sweep aborts pending mocked S3 DeleteObject immediately on SIGTERM shutdown", async () => {
    const key1 = "kyc/e5f-sigterm/doc1.pdf";
    const key2 = "kyc/e5f-sigterm/doc2.pdf";
    const task = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      scope: "farmer_deletion",
      status: "pending",
      documents: [
        { docType: "identity_proof", storageKey: key1, storageDeleted: false },
        { docType: "land_record", storageKey: key2, storageDeleted: false },
      ],
    });

    let signalSawAbort = false;
    let markDeleteEntered = null;
    const deleteEnteredPromise = new Promise((r) => {
      markDeleteEntered = r;
    });

    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key, signal }) => {
        markDeleteEntered();
        await new Promise((resolve, reject) => {
          if (signal?.aborted) {
            signalSawAbort = true;
            return reject(new Error("Aborted before start"));
          }
          const timer = setTimeout(() => {
            s3DeletedKeys.push(key);
            resolve();
          }, 2000);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            signalSawAbort = true;
            reject(new Error("Aborted by SIGTERM periodic shutdown"));
          });
        });
      },
    });

    let shutdownResult = null;
    try {
      const periodicPromise = recoverPendingKycCleanupTasks({ limit: 5 });
      await deleteEnteredPromise;

      const shutdownHandler = createGracefulShutdownHandler({
        beginRecoveryShutdown: () => beginKycCleanupShutdown(),
        waitForActiveRecoverySweep: (graceMs) => waitForActiveKycCleanupSweep(graceMs),
        closeDatabase: async () => {},
        recoveryGraceMs: 2000,
        forceTimeoutMs: 5000,
      });

      shutdownResult = await new Promise((resolve, reject) => {
        shutdownHandler("SIGTERM", (err, waitRes) => {
          if (err) reject(err);
          else resolve(waitRes);
        });
      });

      const sweepSummary = await periodicPromise;
      assert.strictEqual(signalSawAbort, true);
      assert.strictEqual(sweepSummary.timedOut, true);
      assert.strictEqual(shutdownResult.waited, true);
      assert.strictEqual(shutdownResult.completed, true);
      assert.strictEqual(shutdownResult.timedOut, false);
      assert.strictEqual(s3DeletedKeys.length, 0);

      const postAbortTask = await KycCleanupTask.findById(task._id).lean();
      assert.strictEqual(postAbortTask.status, "failed");
      assert.strictEqual(postAbortTask.documents.length, 2);

      // New sweeps blocked during shutdown
      const blocked = await recoverPendingKycCleanupTasks({ limit: 5 });
      assert.strictEqual(blocked.skipped, true);
      assert.strictEqual(blocked.reason, "shutting_down");
    } finally {
      resetKycCleanupShutdownState();
    }

    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });
    const finalRecover = await recoverPendingKycCleanupTasks({ limit: 5 });
    assert.strictEqual(finalRecover.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, [key1, key2]);
  });

  test("21. E5F-4: Active failed/degraded state overrides stale timed_out status & null deletionRequestedAt obeys bounded lease age", async () => {
    // 1. Trigger a historical timed_out state via bounded boot recovery timeout
    s3DelayMs = 200;
    const tTask = await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "pending",
      documents: [{ docType: "identity_proof", storageKey: "kyc/e5f-prio/hang.pdf", storageDeleted: false }],
    });
    const bootTimeout = await runBoundedKycCleanupRecovery({ timeoutMs: 60 });
    assert.strictEqual(bootTimeout.timedOut, true);
    await bootTimeout.backgroundPromise?.catch(() => null);
    s3DelayMs = 0;

    // 2. Introduce an active failed task while lastTimedOut is still set -> health MUST report `degraded`, not `timed_out`
    await KycCleanupTask.create({
      farmerId: new mongoose.Types.ObjectId(),
      status: "failed",
      documents: [{ docType: "identity_proof", storageKey: "kyc/e5f-prio/failed.pdf", storageDeleted: false }],
    });

    const healthDuringDegraded = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthDuringDegraded.body.status, "degraded");
    assert.strictEqual(healthDuringDegraded.body.kycCleanupRecovery.status, "degraded");
    assert.strictEqual(healthDuringDegraded.body.kycCleanupRecovery.failedTaskCount, 1);

    // Clear all tasks and re-run healthy sweep -> clears historical timed_out
    await KycCleanupTask.deleteMany({ _id: { $ne: tTask._id } });
    await recoverPendingKycCleanupTasks({ limit: 10 });

    // 3. Freshly updated user with deletionStatus='deleting' and deletionRequestedAt=null MUST NOT unlock immediately
    const lockedUser = await User.create({
      name: "Null RequestedAt Farmer",
      email: "e5f_null_req@test.com",
      password: hashedPassword,
      role: "farmer",
      isActive: false,
      preDeletionIsActive: false,
      deletionStatus: "deleting",
      deletionRequestedAt: null,
    });

    const immediateSweep = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 120 });
    assert.strictEqual(immediateSweep.recoveredLocks, 0);
    assert.strictEqual((await User.findById(lockedUser._id).lean()).deletionStatus, "deleting");

    // Once bounded leaseMs elapses past updatedAt, recovery safely unlocks while preserving original isActive=false
    await new Promise((r) => setTimeout(r, 140));
    const agedSweep = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 120 });
    assert.strictEqual(agedSweep.recoveredLocks, 1);
    const unlockedUser = await User.findById(lockedUser._id).lean();
    assert.strictEqual(unlockedUser.deletionStatus, "active");
    assert.strictEqual(unlockedUser.isActive, false);
  });

  test("22. E5H: Combined AbortSignal cancels on either caller signal or shutdown signal, and succeeds cleanly when un-aborted", async () => {
    // Subcase A: Caller deps.signal aborts post-commit S3 cleanup
    const f1 = await createFarmerWithKyc({
      hashedPassword,
      email: "e5h_caller_abort@test.com",
      name: "Caller Abort Farmer",
      keys: ["kyc/e5h/caller-abort.pdf"],
    });
    const callerCtrlA = new AbortController();
    let enteredA = null;
    const enteredPromiseA = new Promise((r) => {
      enteredA = r;
    });
    const abortDelPromiseA = executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: f1.farmer,
      deps: {
        signal: callerCtrlA.signal,
        storage: {
          deletePrivateObject: async ({ key, signal }) =>
            new Promise((resolve, reject) => {
              enteredA();
              if (signal?.aborted) return reject(new Error("Aborted upfront"));
              const t = setTimeout(() => {
                s3DeletedKeys.push(key);
                resolve();
              }, 2000);
              signal?.addEventListener("abort", () => {
                clearTimeout(t);
                reject(new Error("Aborted by caller signal"));
              });
            }),
        },
      },
    });
    await enteredPromiseA;
    callerCtrlA.abort();
    const resA = await abortDelPromiseA;
    assert.strictEqual(resA.statusCode, 200);
    assert.strictEqual(resA.payload.kycCleanup.status, "pending_retry");
    assert.strictEqual(s3DeletedKeys.length, 0);

    // Subcase B: Shutdown signal STILL aborts active cleanup even when caller supplies an un-aborted deps.signal
    const f2 = await createFarmerWithKyc({
      hashedPassword,
      email: "e5h_shutdown_abort@test.com",
      name: "Shutdown Over Caller Farmer",
      keys: ["kyc/e5h/shutdown-abort.pdf"],
    });
    const callerCtrlB = new AbortController();
    let enteredB = null;
    const enteredPromiseB = new Promise((r) => {
      enteredB = r;
    });
    let sawMergedAbortB = false;

    try {
      const shutdownDelPromiseB = executeSafeFarmerDeletion({
        adminId: adminUser._id,
        targetUser: f2.farmer,
        deps: {
          signal: callerCtrlB.signal,
          storage: {
            deletePrivateObject: async ({ key, signal }) =>
              new Promise((resolve, reject) => {
                enteredB();
                if (signal?.aborted) {
                  sawMergedAbortB = true;
                  return reject(new Error("Aborted upfront"));
                }
                const t = setTimeout(() => {
                  s3DeletedKeys.push(key);
                  resolve();
                }, 2000);
                signal?.addEventListener("abort", () => {
                  clearTimeout(t);
                  sawMergedAbortB = true;
                  reject(new Error("Aborted by shutdown while caller signal active"));
                });
              }),
          },
        },
      });
      await enteredPromiseB;
      assert.strictEqual(callerCtrlB.signal.aborted, false);
      beginKycCleanupShutdown();
      const waitRes = await waitForActiveKycCleanupSweep(2000);
      const resB = await shutdownDelPromiseB;
      assert.strictEqual(sawMergedAbortB, true);
      assert.strictEqual(waitRes.waited, true);
      assert.strictEqual(waitRes.completed, true);
      assert.strictEqual(waitRes.timedOut, false);
      assert.strictEqual(resB.statusCode, 200);
      assert.strictEqual(resB.payload.kycCleanup.status, "pending_retry");
    } finally {
      resetKycCleanupShutdownState();
    }

    // Subcase C: Neither caller signal nor shutdown signal aborts -> normal cleanup completes cleanly
    const f3 = await createFarmerWithKyc({
      hashedPassword,
      email: "e5h_normal_ok@test.com",
      name: "Unaborted Caller Farmer",
      keys: ["kyc/e5h/normal-ok.pdf"],
    });
    const callerCtrlC = new AbortController();
    const resC = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: f3.farmer,
      deps: {
        signal: callerCtrlC.signal,
      },
    });
    assert.strictEqual(resC.statusCode, 200);
    assert.strictEqual(resC.payload.kycCleanup.status, "completed");
    assert.ok(s3DeletedKeys.includes("kyc/e5h/normal-ok.pdf"));

    // Clean up failed tasks from Subcases A & B
    const retryCleanup = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(retryCleanup.completed, 2);
  });
});

// ============================================================================
// PART B — ISOLATED STANDALONE MONGOD SUITE (Tests 9, 10, 11B)
// ============================================================================

describe("PHASE 8C STEP 4D-E5B (Standalone MongoDB): DB-First Compensation, Locks & Recovery", () => {
  let ctx;
  let adminUser;
  let adminToken;
  let hashedPassword;
  let s3DeletedKeys;

  before(async () => {
    ctx = await startIsolatedTestNode({
      replicaSet: false,
      dbName: "terrafresh_e5b_sa_test",
      prefix: "terrafresh-e5b-sa-",
    });
    assert.strictEqual(
      isTransactionSupportedTopology(),
      false,
      "Standalone suite MUST run with transactionsSupported === false"
    );
    ({ adminUser, adminToken, hashedPassword } = await seedAdmin("e5b_sa_admin@test.com"));
  });

  beforeEach(async () => {
    resetAllRateLimiters();
    await KycApplication.deleteMany({});
    await KycCleanupTask.deleteMany({});
    await User.deleteMany({ _id: { $ne: adminUser._id } });
    s3DeletedKeys = [];

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => ({ key }),
      createPresignedDownloadUrl: async ({ key }) => ({
        url: `https://terrafresh-private-kyc.s3.ap-south-1.amazonaws.com/${encodeURIComponent(key)}`,
        expiresInSeconds: 90,
      }),
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });
  });

  after(async () => {
    await ctx?.stop();
  });

  test("9. Standalone mongod: DB deletes complete before first S3 delete & concurrent DELETE yields 200 + deterministic 404/409 (never 500)", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_concurrent@test.com",
      name: "Standalone Farmer",
      keys: ["kyc/standalone-conc/doc.pdf"],
    });

    let firstS3Snapshot = null;
    setKycStorageAdapterForTests({
      deletePrivateObject: async ({ key }) => {
        if (!firstS3Snapshot) {
          firstS3Snapshot = {
            userExists: Boolean(await User.findById(farmer._id).lean()),
            appExists: Boolean(await KycApplication.findById(app._id).lean()),
          };
        }
        s3DeletedKeys.push(key);
      },
    });

    const [r1, r2] = await Promise.all([
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
      apiCall(ctx.baseUrl, "DELETE", `/api/admin/users/${farmer._id}`, adminToken),
    ]);

    const sorted = [r1.status, r2.status].sort((a, b) => a - b);
    assert.strictEqual(sorted[0], 200);
    assert.ok([404, 409].includes(sorted[1]), `Expected 404 or 409 for duplicate concurrent delete, got ${sorted[1]}`);
    assert.strictEqual(r1.status === 500 || r2.status === 500, false);

    assert.ok(firstS3Snapshot);
    assert.strictEqual(firstS3Snapshot.userExists, false);
    assert.strictEqual(firstS3Snapshot.appExists, false);
    assert.deepStrictEqual(s3DeletedKeys, keys);
    assert.strictEqual(await KycCleanupTask.countDocuments({ farmerId: farmer._id }), 1);
  });

  test("10. Standalone mongod: DB delete failure compensates cleanly (0 S3 deletes, intact docs) & crashed staged tasks obey safety invariant", async () => {
    // Part A: Simulated User deletion failure after KycApplication deletion
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_dbfail@test.com",
      name: "SA DB Fail Farmer",
      keys: ["kyc/standalone-fail/doc.pdf"],
    });

    const failRes = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer,
      deps: {
        deleteUserFn: async () => {
          throw new Error("Simulated standalone User delete failure");
        },
      },
    });

    assert.strictEqual(failRes.statusCode, 500);
    assert.deepStrictEqual(s3DeletedKeys, []);

    const restoredUser = await User.findById(farmer._id).lean();
    assert.ok(restoredUser);
    assert.strictEqual(restoredUser.deletionStatus, "active");
    assert.strictEqual(restoredUser.isActive, true);

    const restoredApp = await KycApplication.findById(app._id).lean();
    assert.ok(restoredApp);
    assert.strictEqual(restoredApp.documents[0].storageKey, keys[0]);
    assert.strictEqual(restoredApp.documents[0].storageDeleted, false);
    assert.strictEqual(await KycCleanupTask.countDocuments({ farmerId: farmer._id }), 0);

    // Part B: If a stale "staged" task remains while User & App still exist, recovery MUST refuse to delete S3
    await KycCleanupTask.create({
      farmerId: farmer._id,
      applicationId: app._id,
      status: "staged",
      claimToken: "stale-staged",
      claimExpiresAt: new Date(Date.now() - 10_000),
      documents: [{ docType: "identity_proof", storageKey: keys[0], storageDeleted: false }],
    });

    const guardSummary = await recoverPendingKycCleanupTasks({ limit: 10 });
    assert.strictEqual(guardSummary.abortedLive, 1);
    assert.strictEqual(s3DeletedKeys.length, 0);
    assert.ok(await KycApplication.findById(app._id).lean());

    // Part C: Simulated crash right after standalone DB delete (User & App gone, staged task remains) recovers cleanly
    const crashedFarmer = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_crashed@test.com",
      name: "SA Crashed Promote Farmer",
      keys: ["kyc/standalone-crashed/doc.pdf"],
    });

    const crashRes = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: crashedFarmer.farmer,
      deps: {
        leaseMs: 50,
        promoteStagedTaskFn: async () => {
          throw new Error("Simulated crash before promoting staged cleanup task");
        },
      },
    });
    assert.strictEqual(crashRes.statusCode, 200);
    assert.strictEqual(crashRes.payload.kycCleanup.status, "pending_retry");
    assert.strictEqual(s3DeletedKeys.length, 0);

    await new Promise((r) => setTimeout(r, 70));
    const recoverSummary = await runBoundedKycCleanupRecovery({ timeoutMs: 2000, leaseMs: 50 });
    assert.strictEqual(recoverSummary.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, crashedFarmer.keys);
  });

  test("11B. Standalone mongod: Farmer deletion lock blocks concurrent KYC approval from promoting a deleting farmer", async () => {
    const { farmer, app, keys } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_reviewlock@test.com",
      name: "SA Review Lock Farmer",
      keys: ["kyc/standalone-lock/doc.pdf"],
    });

    // Lock farmer directly as deleting (mid-deletion state)
    await User.updateOne(
      { _id: farmer._id },
      { $set: { deletionStatus: "deleting", isActive: false } }
    );

    const reviewRes = await executeKycReviewDecision({
      req: { user: { _id: adminUser._id } },
      existingApp: app.toObject(),
      decision: "verified",
      reason: "",
    });

    assert.strictEqual(reviewRes.statusCode, 500);
    const unchangedUser = await User.findById(farmer._id).lean();
    assert.strictEqual(unchangedUser.isVerified, false);
    assert.strictEqual(unchangedUser.kycStatus, "pending_review");
    const unchangedApp = await KycApplication.findById(app._id).lean();
    assert.strictEqual(unchangedApp.status, "pending_review");
    assert.deepStrictEqual(s3DeletedKeys, []);
  });

  test("15B. E5D-B (Standalone): Concurrent KYC upload vs locked/deleting farmer rejects at DB write boundary and deletes new S3 object", async () => {
    const farmer = await User.create({
      name: "SA Upload Race Farmer",
      email: "e5b_sa_uploadrace@test.com",
      password: hashedPassword,
      phone: "+91 98765 00301",
      role: "farmer",
      isVerified: false,
      kycStatus: "not_submitted",
      isActive: true,
    });
    const farmerToken = jwt.sign({ id: farmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    let uploadedKey = null;
    let releaseBarrier = null;
    const barrierPromise = new Promise((r) => {
      releaseBarrier = r;
    });
    let signalStarted = null;
    const startedPromise = new Promise((r) => {
      signalStarted = r;
    });

    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        uploadedKey = key;
        signalStarted();
        await barrierPromise;
        return { key };
      },
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });

    const uploadPromise = fetch(`${ctx.baseUrl}/api/farmer/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${farmerToken}` },
      body: buildMultipartKycForm({
        fields: { docType: "identity_proof", fullName: "SA Upload Race Farmer", phone: "+91 98765 00301" },
      }),
    });

    await startedPromise;
    // Simulate standalone deletion locking farmer after upload passed auth
    await User.updateOne(
      { _id: farmer._id },
      { $set: { deletionStatus: "deleting", isActive: false, preDeletionIsActive: true } }
    );
    releaseBarrier();

    const uploadRes = await uploadPromise;
    assert.strictEqual(uploadRes.status, 409);
    assert.deepStrictEqual(s3DeletedKeys, [uploadedKey]);
    assert.strictEqual(await KycApplication.countDocuments({ farmer: farmer._id }), 0);
  });

  test("16. E5D-A (Standalone): All crash points, compensation failure recovery, and suspended isActive=false preservation recover cleanly", async () => {
    // Boundary 1: Crash after claimUserForDeletionFn, BEFORE staged task created -> preserves preDeletionIsActive (false)
    const suspendedFarmer1 = await User.create({
      name: "Suspended Crash1 Farmer",
      email: "e5b_sa_crash1@test.com",
      password: hashedPassword,
      role: "farmer",
      isActive: false,
      deletionStatus: "active",
    });
    const crash1Res = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: suspendedFarmer1,
      deps: {
        leaseMs: 50,
        simulateHardCrashForTests: true,
        afterStandaloneClaimFn: async () => {
          throw new Error("Crash right after User lock claim");
        },
      },
    });
    assert.strictEqual(crash1Res.statusCode, 500);
    await new Promise((r) => setTimeout(r, 70));
    const rec1 = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 50 });
    assert.strictEqual(rec1.recoveredLocks, 1);
    const reloaded1 = await User.findById(suspendedFarmer1._id).lean();
    assert.strictEqual(reloaded1.deletionStatus, "active");
    assert.strictEqual(reloaded1.isActive, false, "Previously suspended farmer MUST stay isActive: false");

    // Boundary 2: Crash after staged task created, BEFORE deleteApplicationFn -> preserves suspended isActive: false, 0 S3 deletes
    const suspendedFarmer2 = await User.create({
      name: "Suspended Crash2 Farmer",
      email: "e5b_sa_crash2@test.com",
      password: hashedPassword,
      role: "farmer",
      isActive: false,
      kycStatus: "pending_review",
    });
    const app2 = await KycApplication.create({
      farmer: suspendedFarmer2._id,
      status: "pending_review",
      applicantDetails: { fullName: "Suspended Crash2 Farmer", phone: "+91 98765 00302" },
      documents: [
        {
          docType: "identity_proof",
          storageKey: "kyc/sa-crash2/doc.pdf",
          originalName: "doc.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          isActive: true,
        },
      ],
    });
    const crash2Res = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: suspendedFarmer2,
      deps: {
        leaseMs: 50,
        simulateHardCrashForTests: true,
        afterStagedTaskCreatedFn: async () => {
          throw new Error("Simulated hard crash before KycApplication deletion");
        },
      },
    });
    assert.strictEqual(crash2Res.statusCode, 500);
    await new Promise((r) => setTimeout(r, 70));
    const rec2 = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 50 });
    assert.strictEqual(rec2.abortedLive, 1);
    assert.strictEqual(s3DeletedKeys.length, 0);
    const reloaded2 = await User.findById(suspendedFarmer2._id).lean();
    assert.strictEqual(reloaded2.deletionStatus, "active");
    assert.strictEqual(reloaded2.isActive, false, "Suspended farmer MUST stay inactive after staged rollback recovery");
    assert.ok(await KycApplication.findById(app2._id).lean());

    // Boundary 3A: Hard crash AFTER deleteApplicationFn BEFORE deleteUserFn (no in-request compensation ran)
    const { farmer: farmer3a, app: app3a, keys: keys3a } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_crash3a@test.com",
      name: "SA Crash3A Farmer",
      keys: ["kyc/sa-crash3a/doc.pdf"],
    });
    const crash3aRes = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer3a,
      deps: {
        leaseMs: 50,
        simulateHardCrashForTests: true,
        afterApplicationDeleteBeforeUserDeleteFn: async () => {
          throw new Error("Simulated hard crash after KycApplication deletion before User deletion");
        },
      },
    });
    assert.strictEqual(crash3aRes.statusCode, 500);
    assert.strictEqual(await KycApplication.findById(app3a._id).lean(), null);
    await new Promise((r) => setTimeout(r, 70));
    const rec3a = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 50 });
    assert.strictEqual(rec3a.abortedLive, 1);
    assert.strictEqual(s3DeletedKeys.length, 0);
    assert.strictEqual((await User.findById(farmer3a._id).lean()).deletionStatus, "active");
    assert.strictEqual((await KycApplication.findById(app3a._id).lean()).documents[0].storageKey, keys3a[0]);

    // Boundary 3B & 4: Explicit compensation failure (restoreApplicationSnapshot throws while User survives deleting)
    const { farmer: farmer3, app: app3, keys: keys3 } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5b_sa_crash3@test.com",
      name: "SA Crash3 Farmer",
      keys: ["kyc/sa-crash3/doc.pdf"],
    });

    const compFailRes = await executeSafeFarmerDeletion({
      adminId: adminUser._id,
      targetUser: farmer3,
      deps: {
        leaseMs: 50,
        forceAppRestoreFailure: true,
        forceUserUnlockFailure: true,
        deleteUserFn: async () => {
          throw new Error("Simulated User delete failure + restore compensation failure");
        },
      },
    });
    assert.strictEqual(compFailRes.statusCode, 500);
    assert.strictEqual(s3DeletedKeys.length, 0);

    // At this exact point: User survives in "deleting", KycApplication is null, staged task holds snapshot, and health reports degraded!
    const lockedUser = await User.findById(farmer3._id).lean();
    assert.strictEqual(lockedUser.deletionStatus, "deleting");
    assert.strictEqual(await KycApplication.findById(app3._id).lean(), null);
    const stagedBefore = await KycCleanupTask.findOne({ farmerId: farmer3._id, status: "staged" }).lean();
    assert.ok(stagedBefore);
    assert.ok(stagedBefore.applicationSnapshot);

    const healthDuringWedge = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthDuringWedge.body.status, "degraded");
    assert.strictEqual(healthDuringWedge.body.kycCleanupRecovery.stagedTaskCount, 1);
    assert.strictEqual(healthDuringWedge.body.kycCleanupRecovery.deletingUserCount, 1);

    // Next recovery sweep restores missing KycApplication from durable snapshot, unlocks User, and clears staged task WITHOUT deleting S3!
    await new Promise((r) => setTimeout(r, 80));
    const rec3 = await recoverPendingKycCleanupTasks({ limit: 10, leaseMs: 50 });
    assert.strictEqual(rec3.abortedLive, 1);
    assert.strictEqual(s3DeletedKeys.length, 0);

    const unwedgedUser = await User.findById(farmer3._id).lean();
    assert.strictEqual(unwedgedUser.deletionStatus, "active");
    assert.strictEqual(unwedgedUser.isActive, true);
    const restoredApp3 = await KycApplication.findById(app3._id).lean();
    assert.ok(restoredApp3);
    assert.strictEqual(restoredApp3.documents[0].storageKey, keys3[0]);
    assert.strictEqual(await KycCleanupTask.countDocuments({ farmerId: farmer3._id }), 0);

    // Health recovers to healthy
    const healthRecovered = await apiCall(ctx.baseUrl, "GET", "/api/health");
    assert.strictEqual(healthRecovered.body.status, "healthy");
    assert.strictEqual(healthRecovered.body.kycCleanupRecovery.unresolvedTaskCount, 0);
  });

  test("17. E5F-1d (Standalone): Production mode rejects Standalone topology before S3 or MongoDB mutation", async () => {
    const { farmer, app } = await createFarmerWithKyc({
      hashedPassword,
      email: "e5f_sa_prodguard@test.com",
      name: "Prod Guard Farmer",
      keys: ["kyc/prod-guard/existing.pdf"],
    });
    const farmerToken = jwt.sign({ id: farmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    let uploadCalled = 0;
    setKycStorageAdapterForTests({
      uploadPrivateObject: async () => {
        uploadCalled += 1;
        return { key: "unexpected" };
      },
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      assert.throws(
        () => assertProductionReplicaSetTopology(isTransactionSupportedTopology()),
        (err) => err?.code === "REPLICA_SET_REQUIRED"
      );

      // Farmer KYC upload blocked (503) BEFORE calling S3 upload
      const freshFarmer = await User.create({
        name: "Prod Guard Upload Farmer",
        email: "e5f_sa_prod_upload@test.com",
        password: hashedPassword,
        phone: "+91 98765 00401",
        role: "farmer",
        isActive: true,
      });
      const freshToken = jwt.sign({ id: freshFarmer._id, role: "farmer" }, JWT_SECRET, {
        expiresIn: "1h",
      });

      const uploadRes = await fetch(`${ctx.baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${freshToken}` },
        body: buildMultipartKycForm({
          fields: { docType: "identity_proof", fullName: "Prod Guard Upload Farmer", phone: "+91 98765 00401" },
        }),
      });
      assert.strictEqual(uploadRes.status, 503);
      assert.strictEqual(uploadCalled, 0);
      assert.strictEqual(await KycApplication.countDocuments({ farmer: freshFarmer._id }), 0);

      // Farmer deletion & review blocked (503) BEFORE claiming User or deleting S3
      const delRes = await executeSafeFarmerDeletion({
        adminId: adminUser._id,
        targetUser: farmer,
      });
      assert.strictEqual(delRes.statusCode, 503);
      assert.strictEqual(delRes.payload.code, "REPLICA_SET_REQUIRED");
      assert.strictEqual((await User.findById(farmer._id).lean()).deletionStatus, "active");
      assert.ok(await KycApplication.findById(app._id).lean());
      assert.strictEqual(s3DeletedKeys.length, 0);

      const reviewRes = await executeKycReviewDecision({
        req: { user: { _id: adminUser._id } },
        existingApp: app.toObject(),
        decision: "verified",
      });
      assert.strictEqual(reviewRes.statusCode, 503);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  test("18. E5F-1abc (Standalone): Failed DB rollback NEVER deletes referenced S3 object and defers cleanup safely until app ref disappears", async () => {
    const farmer = await User.create({
      name: "Comp Fail Upload Farmer",
      email: "e5f_sa_compfail_upload@test.com",
      password: hashedPassword,
      phone: "+91 98765 00402",
      role: "farmer",
      isActive: true,
    });
    const farmerToken = jwt.sign({ id: farmer._id, role: "farmer" }, JWT_SECRET, {
      expiresIn: "1h",
    });

    let uploadedKey = null;
    setKycStorageAdapterForTests({
      uploadPrivateObject: async ({ key }) => {
        uploadedKey = key;
        return { key };
      },
      deletePrivateObject: async ({ key }) => {
        s3DeletedKeys.push(key);
      },
    });

    // Simulate User.updateOne sync failure AND KycApplication.deleteOne compensation failure together!
    const origUpdateOne = User.updateOne.bind(User);
    const origDeleteOne = KycApplication.deleteOne.bind(KycApplication);
    User.updateOne = async () => {
      throw new Error("Simulated standalone User sync outage");
    };
    KycApplication.deleteOne = async () => {
      throw new Error("Simulated standalone KycApplication rollback failure");
    };

    try {
      const uploadRes = await fetch(`${ctx.baseUrl}/api/farmer/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${farmerToken}` },
        body: buildMultipartKycForm({
          fields: { docType: "identity_proof", fullName: "Comp Fail Upload Farmer", phone: "+91 98765 00402" },
        }),
      });
      assert.strictEqual(uploadRes.status, 500);
    } finally {
      User.updateOne = origUpdateOne;
      KycApplication.deleteOne = origDeleteOne;
    }

    // Active KycApplication still references uploadedKey -> 0 S3 deletes MUST have fired!
    const survivingApp = await KycApplication.findOne({ farmer: farmer._id }).lean();
    assert.ok(survivingApp);
    assert.strictEqual(survivingApp.documents[0].storageKey, uploadedKey);
    assert.strictEqual(s3DeletedKeys.length, 0, "S3 deletion MUST NOT run while live KycApplication references key");

    // Durable deferred cleanup task recorded & ignores S3 deletion while KycApplication still exists
    const task = await KycCleanupTask.findOne({ farmerId: farmer._id, scope: "orphaned_upload" }).lean();
    assert.ok(task);
    assert.strictEqual(task.status, "deferred");

    const deferredCheck = await recoverPendingKycCleanupTasks({ limit: 10, ignoreDeferral: true });
    assert.strictEqual(deferredCheck.deferred, 1);
    assert.strictEqual(s3DeletedKeys.length, 0);

    // Once surviving KycApplication is removed (no live ref), cleanup executes cleanly
    await KycApplication.deleteOne({ _id: survivingApp._id });
    const cleanupAfterRemoval = await recoverPendingKycCleanupTasks({ limit: 10, ignoreDeferral: true });
    assert.strictEqual(cleanupAfterRemoval.completed, 1);
    assert.deepStrictEqual(s3DeletedKeys, [uploadedKey]);
  });
});
