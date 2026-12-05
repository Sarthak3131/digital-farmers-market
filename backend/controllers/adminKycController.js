import crypto from "crypto";
import mongoose from "mongoose";
import User from "../models/User.js";
import KycApplication from "../models/KycApplication.js";
import KycCleanupTask from "../models/KycCleanupTask.js";
import Notification from "../models/Notification.js";
import { formatSafeKycDocument } from "./kycController.js";
import { getKycStorageAdapter } from "../services/s3KycStorage.js";
import { isTransactionSupportedTopology } from "./orderController.js";

export const DEFAULT_KYC_CLEANUP_LEASE_MS = Math.max(
  50,
  Number(process.env.KYC_CLEANUP_LEASE_MS) || 60_000
);

const ALLOWED_QUEUE_STATUSES = new Set(["pending_review", "verified", "rejected"]);

const FARMER_SAFE_SELECT =
  "name email phone farmName location farmAddress farmSizeAcres primaryCrops isVerified kycStatus isActive riskScore createdAt";
const REVIEWER_SAFE_SELECT = "name email";

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const formatSafePersonRef = (person) => {
  if (!person || typeof person !== "object") return null;
  if (!person._id) return null;
  return {
    _id: person._id,
    name: person.name || "",
    email: person.email || "",
  };
};

export const formatSafeAdminKycApplication = (app) => {
  if (!app) return null;

  const farmerObj =
    app.farmer && typeof app.farmer === "object" && app.farmer._id
      ? {
          _id: app.farmer._id,
          name: app.farmer.name || "",
          email: app.farmer.email || "",
          phone: app.farmer.phone || "",
          farmName: app.farmer.farmName || "",
          location: app.farmer.location || "",
          farmAddress: app.farmer.farmAddress || {},
          farmSizeAcres: app.farmer.farmSizeAcres ?? null,
          primaryCrops: Array.isArray(app.farmer.primaryCrops) ? app.farmer.primaryCrops : [],
          isVerified: Boolean(app.farmer.isVerified),
          kycStatus: app.farmer.kycStatus || "not_submitted",
          isActive: app.farmer.isActive !== false,
          riskScore: app.farmer.riskScore || "Low",
          createdAt: app.farmer.createdAt || null,
        }
      : app.farmer || null;

  return {
    _id: app._id,
    status: app.status,
    farmer: farmerObj,
    applicantDetails: app.applicantDetails || {},
    documents: Array.isArray(app.documents) ? app.documents.map(formatSafeKycDocument) : [],
    submittedAt: app.submittedAt,
    reviewedBy: formatSafePersonRef(app.reviewedBy),
    reviewedAt: app.reviewedAt || null,
    rejectionReason: app.rejectionReason || "",
    decisionHistory: Array.isArray(app.decisionHistory)
      ? app.decisionHistory.map((entry) => ({
          decision: entry.decision,
          reason: entry.reason || "",
          reviewedBy: formatSafePersonRef(entry.reviewedBy),
          reviewedAt: entry.reviewedAt,
        }))
      : [],
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
};

export const parseRejectionReason = (body = {}, { required = true } = {}) => {
  const raw = body?.reason !== undefined ? body.reason : body?.rejectionReason;
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    if (!required) return { value: "" };
    return { error: "Rejection reason is required (1 to 500 characters)." };
  }
  if (typeof raw !== "string") {
    return { error: "Rejection reason must be a string." };
  }
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    return { error: "Rejection reason must not exceed 500 characters." };
  }
  return { value: trimmed };
};

export const parseApprovalNote = (body = {}) => {
  const raw = body?.note;
  if (raw === undefined || raw === null || raw === "") {
    return { value: "" };
  }
  if (typeof raw !== "string") {
    return { error: "Approval note must be a string." };
  }
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    return { error: "Approval note must not exceed 500 characters." };
  }
  return { value: trimmed };
};

const emitKycDecisionNotifications = async ({ req, farmerId, farmerName, decision, reason }) => {
  try {
    const io = req.app?.get("io");
    if (decision === "verified") {
      if (io) {
        io.emit("farmer_verified", {
          farmerId,
          farmerName: farmerName || "Farmer",
          verifiedAt: new Date().toISOString(),
        });
      }
      await Notification.create({
        title: "Farmer Verified",
        message: `Farmer ${farmerName || farmerId} was approved by Admin.`,
        type: "success",
        link: "/admin/farmer-verification",
      });
    } else {
      await Notification.create({
        title: "Farmer KYC Rejected",
        message: `Farmer ${farmerName || farmerId} KYC was rejected: ${reason.slice(0, 120)}`,
        type: "warning",
        link: "/admin/farmer-verification",
      });
    }
  } catch (notifErr) {
    console.error("Admin KYC notification failed:", notifErr.message);
  }
};

const populateAdminApplication = (query) =>
  query
    .populate("farmer", FARMER_SAFE_SELECT)
    .populate("reviewedBy", REVIEWER_SAFE_SELECT)
    .populate("decisionHistory.reviewedBy", REVIEWER_SAFE_SELECT);

/**
 * Atomically executes an Admin KYC review decision (`verified` or `rejected`) using a
 * `status: "pending_review"` CAS filter, transaction on replica sets, and explicit
 * standalone compensation if User synchronization fails.
 */
export const executeKycReviewDecision = async ({
  req,
  existingApp,
  decision,
  reason = "",
}) => {
  if (process.env.NODE_ENV === "production" && !isTransactionSupportedTopology()) {
    return {
      statusCode: 503,
      payload: {
        message:
          "KYC review decisions require a transaction-capable MongoDB replica set in production.",
        code: "REPLICA_SET_REQUIRED",
      },
    };
  }

  if (!existingApp) {
    return { statusCode: 404, payload: { message: "KYC application not found." } };
  }

  if (existingApp.status !== "pending_review") {
    return {
      statusCode: 409,
      payload: { message: "This KYC application has already been reviewed." },
    };
  }

  const isApproved = decision === "verified";
  const targetStatus = isApproved ? "verified" : "rejected";
  const docTargetStatus = isApproved ? "valid" : "rejected";
  const now = new Date();
  const adminUserId = req.user._id;

  const priorSnapshot = {
    status: existingApp.status,
    documents: existingApp.documents,
    reviewedBy: existingApp.reviewedBy ?? null,
    reviewedAt: existingApp.reviewedAt ?? null,
    rejectionReason: existingApp.rejectionReason || "",
    decisionHistory: existingApp.decisionHistory || [],
  };

  const updateSpec = {
    $set: {
      status: targetStatus,
      reviewedBy: adminUserId,
      reviewedAt: now,
      rejectionReason: isApproved ? "" : reason,
      "documents.$[activeDoc].status": docTargetStatus,
    },
    $push: {
      decisionHistory: {
        decision: targetStatus,
        reason: isApproved ? reason || "Approved by Admin" : reason,
        reviewedBy: adminUserId,
        reviewedAt: now,
      },
    },
  };

  const arrayFilters = [{ "activeDoc.isActive": { $ne: false } }];

  let updatedApp = null;
  let session = null;

  try {
    const supportsTxn = isTransactionSupportedTopology();
    if (supportsTxn) {
      session = await mongoose.startSession();
      await session.withTransaction(async () => {
        updatedApp = await KycApplication.findOneAndUpdate(
          { _id: existingApp._id, status: "pending_review" },
          updateSpec,
          { new: true, runValidators: true, arrayFilters, session }
        );
        if (!updatedApp) {
          const conflictErr = new Error("This KYC application has already been reviewed.");
          conflictErr.statusCode = 409;
          throw conflictErr;
        }

        const userRes = await User.updateOne(
          { _id: existingApp.farmer, role: "farmer", deletionStatus: { $ne: "deleting" } },
          { $set: { isVerified: isApproved, kycStatus: targetStatus } },
          { session }
        );
        if (!userRes || userRes.matchedCount !== 1) {
          const syncErr = new Error("Failed to synchronize farmer verification state.");
          syncErr.statusCode = 500;
          throw syncErr;
        }
      });
    } else {
      updatedApp = await KycApplication.findOneAndUpdate(
        { _id: existingApp._id, status: "pending_review" },
        updateSpec,
        { new: true, runValidators: true, arrayFilters }
      );
      if (!updatedApp) {
        const conflictErr = new Error("This KYC application has already been reviewed.");
        conflictErr.statusCode = 409;
        throw conflictErr;
      }

      try {
        const userRes = await User.updateOne(
          { _id: existingApp.farmer, role: "farmer", deletionStatus: { $ne: "deleting" } },
          { $set: { isVerified: isApproved, kycStatus: targetStatus } }
        );
        if (!userRes || userRes.matchedCount !== 1) {
          const syncErr = new Error("Failed to synchronize farmer verification state.");
          syncErr.statusCode = 500;
          throw syncErr;
        }
      } catch (userSyncErr) {
        try {
          const restoreRes = await KycApplication.updateOne(
            { _id: existingApp._id },
            { $set: priorSnapshot }
          );
          if (!restoreRes || restoreRes.matchedCount !== 1) {
            console.error("KYC_ADMIN_REVIEW_COMPENSATION_FAILED:", {
              adminId: adminUserId.toString(),
              applicationId: existingApp._id.toString(),
              farmerId: existingApp.farmer.toString(),
              operation: "restore_pending_review_application",
              message: "Expected 1 matched application during review rollback.",
            });
          }
        } catch (compErr) {
          console.error("KYC_ADMIN_REVIEW_COMPENSATION_FAILED:", {
            adminId: adminUserId.toString(),
            applicationId: existingApp._id.toString(),
            farmerId: existingApp.farmer.toString(),
            operation: "restore_pending_review_application",
            message: compErr.message,
          });
        }
        throw userSyncErr;
      }
    }
  } catch (err) {
    if (err.statusCode === 409) {
      return { statusCode: 409, payload: { message: err.message } };
    }
    console.error("Admin KYC review failed:", {
      adminId: adminUserId.toString(),
      applicationId: existingApp._id.toString(),
      farmerId: existingApp.farmer.toString(),
      decision: targetStatus,
      message: err.message,
    });
    return {
      statusCode: 500,
      payload: { message: "Failed to synchronize farmer KYC review decision." },
    };
  } finally {
    if (session) {
      await session.endSession();
    }
  }

  const populated = await populateAdminApplication(
    KycApplication.findById(updatedApp._id)
  ).lean();

  const farmerName =
    populated?.farmer?.name || populated?.applicantDetails?.fullName || "Farmer";

  await emitKycDecisionNotifications({
    req,
    farmerId: existingApp.farmer,
    farmerName,
    decision: targetStatus,
    reason,
  });

  return {
    statusCode: 200,
    payload: {
      message: isApproved
        ? `Farmer "${farmerName}" verified successfully`
        : `KYC application for "${farmerName}" rejected`,
      isVerified: isApproved,
      kycStatus: targetStatus,
      application: formatSafeAdminKycApplication(populated || updatedApp),
    },
  };
};

// @desc    List actual submitted KYC applications with bounded pagination
// @route   GET /api/admin/kyc
// @access  Private/Admin
export const getAdminKycQueue = async (req, res) => {
  try {
    const rawStatus =
      req.query.status === undefined ? "pending_review" : String(req.query.status).trim();
    if (!ALLOWED_QUEUE_STATUSES.has(rawStatus)) {
      return res.status(400).json({
        message: "Invalid status filter. Allowed: pending_review, verified, rejected.",
      });
    }

    const parsedPage = Number.parseInt(req.query.page, 10);
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

    const parsedLimit = Number.parseInt(req.query.limit, 10);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, 50) : 20;
    const skip = (page - 1) * limit;

    const filter = { status: rawStatus };
    const rawSearch = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 80) : "";

    if (rawSearch) {
      const orClauses = [];
      if (mongoose.Types.ObjectId.isValid(rawSearch)) {
        const oid = new mongoose.Types.ObjectId(rawSearch);
        orClauses.push({ _id: oid }, { farmer: oid });
      }
      const regex = new RegExp(escapeRegex(rawSearch), "i");
      orClauses.push(
        { "applicantDetails.fullName": regex },
        { "applicantDetails.farmName": regex },
        { "applicantDetails.primaryCrop": regex },
        { "applicantDetails.farmAddress.city": regex },
        { "applicantDetails.farmAddress.state": regex }
      );

      const matchingFarmers = await User.find({
        role: "farmer",
        $or: [{ name: regex }, { email: regex }, { farmName: regex }],
      })
        .select("_id")
        .limit(100)
        .lean();

      if (matchingFarmers.length > 0) {
        orClauses.push({ farmer: { $in: matchingFarmers.map((u) => u._id) } });
      }

      filter.$or = orClauses;
    }

    const [applications, total] = await Promise.all([
      populateAdminApplication(
        KycApplication.find(filter).sort({ submittedAt: -1, createdAt: -1 }).skip(skip).limit(limit)
      ).lean(),
      KycApplication.countDocuments(filter),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));

    return res.json({
      applications: applications.map(formatSafeAdminKycApplication),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: skip + applications.length < total,
      },
    });
  } catch (error) {
    console.error("Get Admin KYC Queue Error:", error.message);
    return res.status(500).json({ message: "Failed to retrieve KYC verification queue." });
  }
};

// @desc    Get single KYC application details safely for Admin review
// @route   GET /api/admin/kyc/:applicationId
// @access  Private/Admin
export const getAdminKycApplicationById = async (req, res) => {
  try {
    const { applicationId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(applicationId)) {
      return res.status(400).json({ message: "Invalid KYC application identifier." });
    }

    const app = await populateAdminApplication(KycApplication.findById(applicationId)).lean();
    if (!app) {
      return res.status(404).json({ message: "KYC application not found." });
    }

    return res.json({ application: formatSafeAdminKycApplication(app) });
  } catch (error) {
    console.error("Get Admin KYC Detail Error:", error.message);
    return res.status(500).json({ message: "Failed to retrieve KYC application details." });
  }
};

// @desc    Generate short-lived private signed URL for a reviewable KYC document
// @route   GET /api/admin/kyc/:applicationId/documents/:docId/access
// @access  Private/Admin
export const getAdminKycDocumentAccess = async (req, res) => {
  try {
    const { applicationId, docId } = req.params;
    if (
      !mongoose.Types.ObjectId.isValid(applicationId) ||
      !mongoose.Types.ObjectId.isValid(docId)
    ) {
      return res.status(400).json({ message: "Invalid KYC application or document identifier." });
    }

    const app = await KycApplication.findById(applicationId).lean();
    if (!app) {
      return res.status(404).json({ message: "KYC application not found." });
    }

    if (app.status !== "pending_review") {
      return res.status(409).json({
        message: "Only applications pending review allow document access.",
      });
    }

    const doc = Array.isArray(app.documents)
      ? app.documents.find((entry) => entry._id?.toString() === docId)
      : null;

    if (!doc) {
      return res.status(404).json({ message: "KYC document not found." });
    }

    if (doc.isActive === false || doc.storageDeleted || !doc.storageKey) {
      return res.status(404).json({
        message: "Superseded or deleted KYC document is no longer available.",
      });
    }

    const storage = getKycStorageAdapter();
    const signed = await storage.createPresignedDownloadUrl({
      key: doc.storageKey,
      fileName: doc.originalName,
      mimeType: doc.mimeType,
    });

    res.setHeader("Cache-Control", "no-store");
    return res.json({
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      docId: doc._id,
      docType: doc.docType,
      mimeType: doc.mimeType,
      originalName: doc.originalName || "",
    });
  } catch (err) {
    console.error("Admin KYC document access failed:", {
      adminId: req.user._id.toString(),
      applicationId: req.params.applicationId,
      statusCode: err.statusCode || 500,
      message: err.message,
    });
    return res.status(err.statusCode === 503 ? 503 : 500).json({
      message:
        err.statusCode === 503
          ? "KYC document storage is not configured."
          : "Unable to generate document access link.",
    });
  }
};

// @desc    Approve pending KYC application and mark farmer verified
// @route   PUT /api/admin/kyc/:applicationId/approve
// @access  Private/Admin
export const approveAdminKycApplication = async (req, res) => {
  const { applicationId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(applicationId)) {
    return res.status(400).json({ message: "Invalid KYC application identifier." });
  }

  const noteRes = parseApprovalNote(req.body);
  if (noteRes.error) {
    return res.status(400).json({ message: noteRes.error });
  }

  try {
    const existingApp = await KycApplication.findById(applicationId).lean();
    const result = await executeKycReviewDecision({
      req,
      existingApp,
      decision: "verified",
      reason: noteRes.value,
    });
    return res.status(result.statusCode).json(result.payload);
  } catch (err) {
    console.error("Approve Admin KYC Error:", err.message);
    return res.status(500).json({ message: "Failed to approve KYC application." });
  }
};

// @desc    Reject pending KYC application with required reason
// @route   PUT /api/admin/kyc/:applicationId/reject
// @access  Private/Admin
export const rejectAdminKycApplication = async (req, res) => {
  const { applicationId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(applicationId)) {
    return res.status(400).json({ message: "Invalid KYC application identifier." });
  }

  const reasonRes = parseRejectionReason(req.body, { required: true });
  if (reasonRes.error) {
    return res.status(400).json({ message: reasonRes.error });
  }

  try {
    const existingApp = await KycApplication.findById(applicationId).lean();
    const result = await executeKycReviewDecision({
      req,
      existingApp,
      decision: "rejected",
      reason: reasonRes.value,
    });
    return res.status(result.statusCode).json(result.payload);
  } catch (err) {
    console.error("Reject Admin KYC Error:", err.message);
    return res.status(500).json({ message: "Failed to reject KYC application." });
  }
};

const sanitizeCleanupErrorMessage = (err) =>
  String(err?.message || "Storage cleanup failed.")
    .replace(/https?:\/\/\S+/gi, "[redacted]")
    .replace(/s3:\/\/\S+/gi, "[redacted]")
    .replace(/\bkyc\/[a-zA-Z0-9._/-]+/gi, "[redacted-key]")
    .slice(0, 280);

const buildCleanupEntriesFromApp = (existingApp) => {
  const docs = Array.isArray(existingApp?.documents) ? existingApp.documents : [];
  const entries = [];
  const seenKeys = new Set();

  for (const doc of docs) {
    if (!doc || doc.storageDeleted) continue;
    const key = typeof doc.storageKey === "string" ? doc.storageKey.trim() : "";
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    entries.push({
      docId: doc._id || null,
      docType: doc.docType || "",
      storageKey: key,
      storageDeleted: false,
      lastError: "",
    });
  }

  return entries;
};

const isDuplicateKeyError = (err) =>
  Boolean(err && (err.code === 11000 || err?.cause?.code === 11000));

const buildSanitizedCleanupDocs = (entryResults = []) =>
  entryResults.map((entry) => ({
    docId: entry.docId || null,
    docType: entry.docType || "",
    storageKey: entry.storageDeleted ? "" : entry.storageKey,
    storageDeleted: Boolean(entry.storageDeleted),
    lastError: entry.lastError || "",
  }));

export const finalizeCleanupTaskState = async ({
  cleanupTaskId,
  claimToken,
  entryResults,
  deletedCount,
  failedCount,
  now = new Date(),
}) => {
  if (!cleanupTaskId || !claimToken) return null;
  const sanitizedDocs = buildSanitizedCleanupDocs(entryResults);
  const isComplete = failedCount === 0;

  return KycCleanupTask.findOneAndUpdate(
    { _id: cleanupTaskId, claimToken },
    {
      $set: {
        status: isComplete ? "completed" : "failed",
        documents: isComplete
          ? sanitizedDocs
          : sanitizedDocs.filter((d) => !d.storageDeleted),
        claimToken: null,
        claimExpiresAt: null,
        nextRetryAt: null,
        lastError: isComplete
          ? ""
          : `${failedCount} KYC object deletion(s) pending retry (${deletedCount} deleted).`,
        completedAt: isComplete ? new Date(now) : null,
        ...(isComplete ? { applicationSnapshot: null } : {}),
      },
    },
    { new: true }
  ).lean();
};

export const DEFAULT_ORPHAN_DEFER_MS = Math.max(
  50,
  Number(process.env.KYC_CLEANUP_DEFER_MS) || 300_000
);

const activeHttpKycCleanups = new Set();
let isKycRecoveryShuttingDown = false;
const kycCleanupOperationalState = {
  initialized: false,
  lastRunAt: null,
  lastStatus: "never_run",
  lastDurationMs: 0,
  lastAttempted: 0,
  lastCompleted: 0,
  lastFailed: 0,
  lastDeferred: 0,
  lastAbortedLive: 0,
  lastTimedOut: false,
  lastError: "",
};

const markKycCleanupOperationalDegraded = (message) => {
  kycCleanupOperationalState.initialized = true;
  kycCleanupOperationalState.lastRunAt = new Date().toISOString();
  kycCleanupOperationalState.lastStatus = "degraded";
  kycCleanupOperationalState.lastTimedOut = false;
  kycCleanupOperationalState.lastFailed += 1;
  kycCleanupOperationalState.lastError = sanitizeCleanupErrorMessage(message);
};

/**
 * Deletes storage entries with per-object lease ownership re-verification,
 * AbortSignal cancellation support, and immediate durable progress checkpointing.
 *
 * Inherent distributed boundary limitation (Check-Then-Act):
 * Cross-system atomicity between MongoDB lease verification and an external AWS S3 HTTP
 * DeleteObject request is not possible without a two-phase lock in object storage itself.
 * If a worker stalls immediately after MongoDB lease verification (`KycCleanupTask.exists`)
 * and before dispatching `storage.deletePrivateObject`, another worker may reclaim an
 * expired lease and delete the same key concurrently. This single-object overlap is bounded
 * and safe because: (1) recovery verifies `User` and `KycApplication` absence (or active-key
 * non-reference for `orphaned_upload`) before deleting, (2) keys are UUID-scoped per upload,
 * (3) S3 DeleteObject is idempotent, and (4) the stale worker halts before any subsequent key.
 * Furthermore, an AWS SDK DeleteObject HTTP request already transmitted over the wire may
 * still complete server-side if AbortSignal fires mid-flight.
 */
const executeStorageCleanupEntries = async ({
  storage,
  entries = [],
  cleanupTaskId = null,
  claimToken = null,
  signal = null,
  checkShutdown = () => isKycRecoveryShuttingDown,
  verifyBeforeEachObject = true,
  nowFn = () => new Date(),
  _afterDeleteOneEntryHook = null,
}) => {
  const deletedKeysSet = new Set();
  const failedEntries = [];
  const processedEntries = [];
  let leaseLost = false;
  let aborted = false;

  const pushRemainingEntries = (startIdx, reasonMsg) => {
    for (let j = startIdx; j < entries.length; j += 1) {
      const rem = entries[j];
      if (rem.storageDeleted || !rem.storageKey) {
        processedEntries.push({
          ...rem,
          storageKey: "",
          storageDeleted: true,
          lastError: "",
        });
      } else {
        failedEntries.push(reasonMsg);
        processedEntries.push({
          ...rem,
          storageDeleted: false,
          lastError: reasonMsg,
        });
      }
    }
  };

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx];

    if (entry.storageDeleted || !entry.storageKey) {
      processedEntries.push({
        ...entry,
        storageKey: "",
        storageDeleted: true,
        lastError: "",
      });
      continue;
    }

    if (checkShutdown() || signal?.aborted) {
      aborted = true;
      pushRemainingEntries(
        idx,
        "Storage cleanup stopped due to shutdown or recovery timeout."
      );
      break;
    }

    if (verifyBeforeEachObject && cleanupTaskId && claimToken) {
      const stillOwnsLease = await KycCleanupTask.exists({
        _id: cleanupTaskId,
        status: "in_progress",
        claimToken,
        claimExpiresAt: { $gt: nowFn() },
      });
      if (!stillOwnsLease) {
        leaseLost = true;
        pushRemainingEntries(
          idx,
          "Lease expired or superseded by another cleanup worker."
        );
        break;
      }
    }

    try {
      await storage.deletePrivateObject({
        key: entry.storageKey,
        ...(signal ? { signal } : {}),
      });
      deletedKeysSet.add(entry.storageKey);
      processedEntries.push({
        ...entry,
        storageKey: "",
        storageDeleted: true,
        lastError: "",
      });

      // Persist partial progress immediately under claimToken without extending claimExpiresAt
      if (cleanupTaskId && claimToken && idx < entries.length - 1) {
        await KycCleanupTask.updateOne(
          {
            _id: cleanupTaskId,
            status: "in_progress",
            claimToken,
            "documents.storageKey": entry.storageKey,
          },
          {
            $set: {
              "documents.$[done].storageKey": "",
              "documents.$[done].storageDeleted": true,
              "documents.$[done].lastError": "",
            },
          },
          { arrayFilters: [{ "done.storageKey": entry.storageKey }] }
        );
      }

      if (typeof _afterDeleteOneEntryHook === "function") {
        await _afterDeleteOneEntryHook({
          index: idx,
          key: entry.storageKey,
          cleanupTaskId,
          claimToken,
        });
      }
    } catch (s3Err) {
      if (signal?.aborted || checkShutdown()) {
        aborted = true;
      }
      const safeMsg = sanitizeCleanupErrorMessage(s3Err);
      failedEntries.push(safeMsg);
      processedEntries.push({
        ...entry,
        storageDeleted: false,
        lastError: safeMsg,
      });
      if (aborted) {
        pushRemainingEntries(
          idx + 1,
          "Storage cleanup stopped due to shutdown or recovery timeout."
        );
        break;
      }
    }
  }

  return {
    deletedKeysSet,
    deletedCount: deletedKeysSet.size,
    failedCount: failedEntries.length,
    firstFailureMessage: failedEntries[0] || "",
    processedEntries,
    leaseLost,
    aborted,
  };
};

const combineAbortSignals = (callerSignal, shutdownSignal) => {
  if (!callerSignal) {
    return { signal: shutdownSignal, cleanup: () => {} };
  }
  if (!shutdownSignal) {
    return { signal: callerSignal, cleanup: () => {} };
  }
  if (typeof AbortSignal?.any === "function") {
    return {
      signal: AbortSignal.any([callerSignal, shutdownSignal]),
      cleanup: () => {},
    };
  }
  const combinedController = new AbortController();
  const onCallerAbort = () => combinedController.abort(callerSignal.reason);
  const onShutdownAbort = () => combinedController.abort(shutdownSignal.reason);

  if (callerSignal.aborted) {
    onCallerAbort();
  } else if (shutdownSignal.aborted) {
    onShutdownAbort();
  } else {
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    shutdownSignal.addEventListener("abort", onShutdownAbort, { once: true });
  }

  return {
    signal: combinedController.signal,
    cleanup: () => {
      callerSignal.removeEventListener("abort", onCallerAbort);
      shutdownSignal.removeEventListener("abort", onShutdownAbort);
    },
  };
};

const runPostCommitStorageCleanup = async ({
  storage,
  cleanupTask,
  claimToken,
  adminId,
  farmerId,
  applicationId,
  now = new Date(),
  signal = null,
}) => {
  const entries = Array.isArray(cleanupTask?.documents) ? cleanupTask.documents : [];
  const shutdownController = new AbortController();
  const { signal: mergedSignal, cleanup: releaseMergedSignal } = combineAbortSignals(
    signal,
    shutdownController.signal
  );

  const cleanupPromise = (async () => {
    const {
      deletedCount,
      failedCount,
      firstFailureMessage,
      processedEntries,
      leaseLost,
      aborted,
    } = await executeStorageCleanupEntries({
      storage,
      entries,
      cleanupTaskId: cleanupTask._id,
      claimToken,
      signal: mergedSignal,
    });

    if (failedCount > 0) {
      console.error("KYC_DELETE_S3_CLEANUP_FAILED:", {
        adminId: adminId ? adminId.toString() : null,
        farmerId: farmerId.toString(),
        applicationId: applicationId ? applicationId.toString() : null,
        cleanupTaskId: cleanupTask?._id ? cleanupTask._id.toString() : null,
        operation: "farmer_account_delete_s3_cleanup",
        deletedCount,
        failedCount,
        leaseLost,
        aborted,
        message: firstFailureMessage,
      });
    }

    const finalizedTask = await finalizeCleanupTaskState({
      cleanupTaskId: cleanupTask._id,
      claimToken,
      entryResults: processedEntries,
      deletedCount,
      failedCount,
      now,
    });

    if (!finalizedTask) {
      console.warn("KYC_DELETE_S3_CLEANUP_STALE_CLAIM:", {
        farmerId: farmerId.toString(),
        cleanupTaskId: cleanupTask._id.toString(),
        operation: "farmer_account_delete_s3_cleanup",
      });
    }

    if (failedCount > 0 || !finalizedTask || leaseLost || aborted) {
      markKycCleanupOperationalDegraded(
        firstFailureMessage ||
          "Inline KYC S3 cleanup incomplete; background retry queued."
      );
    }

    return {
      deletedCount,
      failedCount,
      finalizedTask,
      staleClaim: !finalizedTask || leaseLost,
      aborted,
    };
  })();

  const tracker = { promise: cleanupPromise, abortController: shutdownController };
  activeHttpKycCleanups.add(tracker);
  try {
    return await cleanupPromise;
  } finally {
    activeHttpKycCleanups.delete(tracker);
    releaseMergedSignal();
  }
};

const restoreApplicationSnapshot = async ({
  deletedAppDoc,
  adminId,
  farmerId,
  _forceFailure = false,
}) => {
  if (!deletedAppDoc) return true;
  try {
    if (_forceFailure) {
      throw new Error("Simulated KycApplication restore failure during compensation.");
    }
    await KycApplication.updateOne(
      { _id: deletedAppDoc._id },
      {
        $setOnInsert: {
          _id: deletedAppDoc._id,
          farmer: deletedAppDoc.farmer,
          status: deletedAppDoc.status,
          applicantDetails: deletedAppDoc.applicantDetails,
          documents: deletedAppDoc.documents || [],
          submittedAt: deletedAppDoc.submittedAt,
          reviewedBy: deletedAppDoc.reviewedBy ?? null,
          reviewedAt: deletedAppDoc.reviewedAt ?? null,
          rejectionReason: deletedAppDoc.rejectionReason || "",
          decisionHistory: deletedAppDoc.decisionHistory || [],
        },
      },
      { upsert: true }
    );
    return true;
  } catch (compErr) {
    console.error("KYC_FARMER_DELETE_COMPENSATION_FAILED:", {
      adminId: adminId ? adminId.toString() : null,
      farmerId: farmerId.toString(),
      applicationId: deletedAppDoc._id.toString(),
      operation: "restore_kyc_application_after_user_delete_failure",
      message: compErr.message,
    });
    return false;
  }
};

const resolveOriginalIsActive = (claimedUser, fallbackTask = null) => {
  if (typeof claimedUser?.preDeletionIsActive === "boolean") {
    return claimedUser.preDeletionIsActive;
  }
  if (typeof claimedUser?.isActive === "boolean") {
    return claimedUser.isActive;
  }
  if (typeof fallbackTask?.farmerPreDeletionIsActive === "boolean") {
    return fallbackTask.farmerPreDeletionIsActive;
  }
  return true;
};

const releaseStandaloneUserDeletionLock = async ({
  claimedUser,
  adminId,
  farmerId,
  fallbackTask = null,
  _forceFailure = false,
}) => {
  const targetId = claimedUser?._id || farmerId;
  if (!targetId) return true;
  const originalIsActive = resolveOriginalIsActive(claimedUser, fallbackTask);
  try {
    if (_forceFailure) {
      throw new Error("Simulated User unlock failure during compensation.");
    }
    await User.updateOne(
      { _id: targetId, deletionStatus: "deleting" },
      {
        $set: {
          isActive: originalIsActive,
          deletionStatus: "active",
          deletionRequestedAt: null,
          preDeletionIsActive: null,
        },
      }
    );
    return true;
  } catch (compErr) {
    console.error("KYC_FARMER_DELETE_COMPENSATION_FAILED:", {
      adminId: adminId ? adminId.toString() : null,
      farmerId: targetId.toString(),
      operation: "release_farmer_deletion_lock_after_failure",
      message: compErr.message,
    });
    return false;
  }
};

/**
 * Deletes a farmer account alongside any associated KycApplication and private S3 documents.
 * Uses a durable DB-first outbox pattern: DB deletion of User and KycApplication and persistence
 * of KycCleanupTask commit before any S3 deletion occurs, preventing data loss on DB rollback.
 */
export const executeSafeFarmerDeletion = async ({
  adminId,
  targetUser,
  deps = {},
}) => {
  const storage = deps.storage || getKycStorageAdapter();
  const leaseMs = Math.max(
    50,
    Number(deps.leaseMs ?? DEFAULT_KYC_CLEANUP_LEASE_MS) || DEFAULT_KYC_CLEANUP_LEASE_MS
  );
  const now = deps.now ? new Date(deps.now) : new Date();
  const claimExpiry = new Date(now.getTime() + leaseMs);
  const runClaimToken = crypto.randomUUID();

  const deleteUserFn =
    deps.deleteUserFn ||
    ((userId, opts = {}) =>
      User.findOneAndDelete({ _id: userId, role: "farmer" }, opts).lean());
  const deleteApplicationFn =
    deps.deleteApplicationFn ||
    ((farmerId, opts = {}) =>
      KycApplication.findOneAndDelete({ farmer: farmerId }, opts).lean());
  const claimUserForDeletionFn =
    deps.claimUserForDeletionFn ||
    ((userId, lockTime) =>
      User.findOneAndUpdate(
        { _id: userId, role: "farmer", deletionStatus: { $ne: "deleting" } },
        [
          {
            $set: {
              preDeletionIsActive: {
                $ifNull: ["$preDeletionIsActive", "$isActive"],
              },
              deletionStatus: "deleting",
              deletionRequestedAt: lockTime,
              isActive: false,
            },
          },
        ],
        { returnDocument: "before", updatePipeline: true }
      ).lean());

  let deletedAppDoc = null;
  let cleanupEntries = [];
  let committedTask = null;
  let session = null;

  try {
    const supportsTxn = isTransactionSupportedTopology();
    if (process.env.NODE_ENV === "production" && !supportsTxn) {
      return {
        statusCode: 503,
        payload: {
          message:
            "Safe farmer deletion requires a transaction-capable MongoDB replica set in production.",
          code: "REPLICA_SET_REQUIRED",
        },
      };
    }

    if (supportsTxn) {
      session = await mongoose.startSession();
      await session.withTransaction(async () => {
        deletedAppDoc = null;
        cleanupEntries = [];
        committedTask = null;

        const deletedUserRes = await deleteUserFn(targetUser._id, { session });
        const userWasDeleted = Boolean(
          deletedUserRes &&
            (deletedUserRes._id || deletedUserRes.deletedCount === 1)
        );
        if (!userWasDeleted) {
          const existingUser = await User.findById(targetUser._id)
            .session(session)
            .select("_id deletionStatus")
            .lean();
          const conflictErr = new Error(
            existingUser && existingUser.deletionStatus === "deleting"
              ? "Farmer deletion is already in progress."
              : "User not found"
          );
          conflictErr.statusCode =
            existingUser && existingUser.deletionStatus === "deleting" ? 409 : 404;
          throw conflictErr;
        }

        deletedAppDoc = await deleteApplicationFn(targetUser._id, { session });
        cleanupEntries = buildCleanupEntriesFromApp(deletedAppDoc);

        if (cleanupEntries.length > 0) {
          const [createdTask] = await KycCleanupTask.create(
            [
              {
                farmerId: targetUser._id,
                applicationId: deletedAppDoc?._id || null,
                initiatedBy: adminId || null,
                scope: "farmer_deletion",
                status: "pending",
                claimToken: null,
                claimExpiresAt: null,
                documents: cleanupEntries,
                attemptCount: 0,
                lastAttemptAt: null,
              },
            ],
            { session }
          );
          committedTask = createdTask.toObject();
        }
      });
    } else {
      const claimedUser = await claimUserForDeletionFn(targetUser._id, now);
      if (!claimedUser) {
        const stillExists = await User.exists({ _id: targetUser._id });
        if (stillExists) {
          return {
            statusCode: 409,
            payload: { message: "Farmer deletion is already in progress." },
          };
        }
        return {
          statusCode: 404,
          payload: { message: "User not found" },
        };
      }

      if (typeof deps.afterStandaloneClaimFn === "function") {
        await deps.afterStandaloneClaimFn({ claimedUser });
      }

      const originalIsActive =
        typeof claimedUser.isActive === "boolean" ? claimedUser.isActive : true;
      let stagedTask = null;
      let userDeletedCommitted = false;

      try {
        const existingApp = await KycApplication.findOne({ farmer: targetUser._id }).lean();
        cleanupEntries = buildCleanupEntriesFromApp(existingApp);

        stagedTask = await KycCleanupTask.create({
          farmerId: targetUser._id,
          applicationId: existingApp?._id || null,
          initiatedBy: adminId || null,
          scope: "farmer_deletion",
          farmerPreDeletionIsActive: originalIsActive,
          applicationSnapshot: existingApp || null,
          status: "staged",
          claimToken: runClaimToken,
          claimExpiresAt: claimExpiry,
          documents: cleanupEntries,
          attemptCount: 0,
          lastAttemptAt: now,
        });

        if (typeof deps.afterStagedTaskCreatedFn === "function") {
          await deps.afterStagedTaskCreatedFn({ stagedTask, existingApp });
        }

        deletedAppDoc = await deleteApplicationFn(targetUser._id);
        const appCleanupEntries = buildCleanupEntriesFromApp(deletedAppDoc);
        if (deletedAppDoc) {
          cleanupEntries = appCleanupEntries;
          await KycCleanupTask.updateOne(
            { _id: stagedTask._id, claimToken: runClaimToken },
            {
              $set: {
                applicationId: deletedAppDoc._id || null,
                applicationSnapshot: deletedAppDoc,
                documents: cleanupEntries,
              },
            }
          );
        }

        if (typeof deps.afterApplicationDeleteBeforeUserDeleteFn === "function") {
          await deps.afterApplicationDeleteBeforeUserDeleteFn({
            stagedTask,
            deletedAppDoc,
          });
        }

        const deletedUserRes = await deleteUserFn(targetUser._id);
        const userWasDeleted = Boolean(
          deletedUserRes &&
            (deletedUserRes._id || deletedUserRes.deletedCount === 1)
        );
        if (!userWasDeleted) {
          const delErr = new Error("Failed to delete farmer user record.");
          delErr.statusCode = 500;
          throw delErr;
        }
        userDeletedCommitted = true;

        if (cleanupEntries.length === 0) {
          try {
            if (typeof deps.promoteStagedTaskFn === "function") {
              await deps.promoteStagedTaskFn(stagedTask._id, runClaimToken);
            } else {
              await KycCleanupTask.deleteOne({
                _id: stagedTask._id,
                status: "staged",
                claimToken: runClaimToken,
              });
            }
          } catch (cleanupNoDocErr) {
            console.warn("KYC_DELETE_EMPTY_STAGED_CLEANUP_WARNING:", {
              farmerId: targetUser._id.toString(),
              cleanupTaskId: stagedTask._id.toString(),
              message: sanitizeCleanupErrorMessage(cleanupNoDocErr),
            });
          }
          committedTask = null;
        } else {
          try {
            const promoteFn =
              deps.promoteStagedTaskFn ||
              ((taskId, token) =>
                KycCleanupTask.findOneAndUpdate(
                  { _id: taskId, status: "staged", claimToken: token },
                  {
                    $set: {
                      status: "pending",
                      claimToken: null,
                      claimExpiresAt: null,
                      applicationSnapshot: null,
                    },
                  },
                  { new: true }
                ).lean());
            committedTask = await promoteFn(stagedTask._id, runClaimToken);
          } catch (promoteErr) {
            console.error("KYC_DELETE_TASK_PROMOTE_WARNING:", {
              adminId: adminId ? adminId.toString() : null,
              farmerId: targetUser._id.toString(),
              cleanupTaskId: stagedTask._id.toString(),
              message: promoteErr.message,
            });
            markKycCleanupOperationalDegraded(
              "Standalone KYC cleanup promotion failed; task deferred to recovery."
            );
            return {
              statusCode: 200,
              payload: {
                message: `User "${targetUser.name}" removed, but ${cleanupEntries.length} KYC storage file(s) could not be deleted immediately and were queued for retry.`,
                warning:
                  "One or more KYC documents could not be deleted from storage immediately; a recoverable cleanup task has been recorded.",
                kycCleanup: {
                  status: "pending_retry",
                  deletedDocuments: 0,
                  pendingDocuments: cleanupEntries.length,
                  taskId: stagedTask._id.toString(),
                },
              },
            };
          }
        }
      } catch (standaloneErr) {
        if (!userDeletedCommitted && !deps.simulateHardCrashForTests) {
          const snapshotToRestore = deletedAppDoc || stagedTask?.applicationSnapshot || null;
          const appRestored = deletedAppDoc
            ? await restoreApplicationSnapshot({
                deletedAppDoc: snapshotToRestore,
                adminId,
                farmerId: targetUser._id,
                _forceFailure: Boolean(deps.forceAppRestoreFailure),
              })
            : true;
          const userRestored = await releaseStandaloneUserDeletionLock({
            claimedUser,
            adminId,
            farmerId: targetUser._id,
            fallbackTask: stagedTask,
            _forceFailure: Boolean(deps.forceUserUnlockFailure),
          });

          if (stagedTask && appRestored && userRestored) {
            try {
              await KycCleanupTask.deleteOne({
                _id: stagedTask._id,
                status: "staged",
                claimToken: runClaimToken,
              });
            } catch (taskCleanupErr) {
              console.error("KYC_FARMER_DELETE_COMPENSATION_FAILED:", {
                farmerId: targetUser._id.toString(),
                cleanupTaskId: stagedTask._id.toString(),
                operation: "delete_staged_cleanup_task_after_rollback",
                message: taskCleanupErr.message,
              });
              markKycCleanupOperationalDegraded(
                "Standalone deletion compensation failed while removing staged task."
              );
            }
          } else if (stagedTask) {
            markKycCleanupOperationalDegraded(
              "Standalone deletion rollback compensation incomplete; recovery scheduled."
            );
            try {
              await KycCleanupTask.updateOne(
                { _id: stagedTask._id, status: "staged" },
                {
                  $set: {
                    claimToken: null,
                    claimExpiresAt: new Date(Date.now() + Math.min(leaseMs, 1000)),
                    lastError:
                      "Standalone rollback compensation failed; queued for recovery.",
                  },
                }
              );
            } catch (markCompErr) {
              console.error("KYC_FARMER_DELETE_COMPENSATION_FAILED:", {
                farmerId: targetUser._id.toString(),
                cleanupTaskId: stagedTask._id.toString(),
                operation: "mark_staged_compensation_failure",
                message: markCompErr.message,
              });
            }
          }
        }
        throw standaloneErr;
      }
    }
  } catch (dbErr) {
    if (dbErr?.statusCode === 404 || dbErr?.statusCode === 409) {
      return {
        statusCode: dbErr.statusCode,
        payload: { message: dbErr.message },
      };
    }

    if (isDuplicateKeyError(dbErr)) {
      return {
        statusCode: 409,
        payload: { message: "Farmer deletion or cleanup task is already active." },
      };
    }

    console.error("KYC_FARMER_DELETE_DB_FAILED:", {
      adminId: adminId ? adminId.toString() : null,
      farmerId: targetUser._id.toString(),
      applicationId: deletedAppDoc?._id ? deletedAppDoc._id.toString() : null,
      message: dbErr.message,
    });

    return {
      statusCode: 500,
      payload: {
        message: "Failed to delete farmer account and associated KYC record.",
      },
    };
  } finally {
    if (session) {
      await session.endSession();
    }
  }

  // DB deletion of User and KycApplication is now durably committed.
  // Execute storage cleanup only post-commit using lease-protected claims.
  if (!committedTask || cleanupEntries.length === 0) {
    return {
      statusCode: 200,
      payload: {
        message: `User "${targetUser.name}" removed successfully`,
        kycCleanup: {
          status: "not_needed",
          deletedDocuments: 0,
          pendingDocuments: 0,
        },
      },
    };
  }

  if (typeof deps.afterDbCommitFn === "function") {
    await deps.afterDbCommitFn({
      cleanupTask: committedTask,
      deletedAppDoc,
      cleanupEntries,
    });
  }

  const attemptTime = new Date();
  const claimedTask = await KycCleanupTask.findOneAndUpdate(
    { _id: committedTask._id, status: "pending" },
    {
      $set: {
        status: "in_progress",
        claimToken: runClaimToken,
        claimExpiresAt: new Date(attemptTime.getTime() + leaseMs),
        lastAttemptAt: attemptTime,
      },
      $inc: { attemptCount: 1 },
    },
    { new: true }
  ).lean();

  if (!claimedTask) {
    return {
      statusCode: 200,
      payload: {
        message: `User "${targetUser.name}" removed, and KYC document cleanup was picked up by background recovery.`,
        kycCleanup: {
          status: "pending_retry",
          deletedDocuments: 0,
          pendingDocuments: cleanupEntries.length,
          taskId: committedTask._id.toString(),
        },
      },
    };
  }

  const cleanupSummary = await runPostCommitStorageCleanup({
    storage,
    cleanupTask: claimedTask,
    claimToken: runClaimToken,
    adminId,
    farmerId: targetUser._id,
    applicationId: deletedAppDoc?._id,
    signal: deps.signal || null,
  });

  const hasPendingStorageCleanup =
    cleanupSummary.failedCount > 0 || cleanupSummary.staleClaim || cleanupSummary.aborted;
  const totalDocs = cleanupEntries.length;

  return {
    statusCode: 200,
    payload: {
      message: hasPendingStorageCleanup
        ? `User "${targetUser.name}" removed, but ${Math.max(1, cleanupSummary.failedCount)} KYC storage file(s) could not be deleted immediately and were queued for retry.`
        : `User "${targetUser.name}" removed successfully`,
      ...(hasPendingStorageCleanup
        ? {
            warning:
              "One or more KYC documents could not be deleted from storage immediately; a recoverable cleanup task has been recorded.",
          }
        : {}),
      kycCleanup: {
        status:
          totalDocs === 0
            ? "not_needed"
            : hasPendingStorageCleanup
            ? "pending_retry"
            : "completed",
        deletedDocuments: cleanupSummary.deletedCount,
        pendingDocuments: cleanupSummary.failedCount,
        ...(hasPendingStorageCleanup && (cleanupSummary.finalizedTask?._id || claimedTask._id)
          ? {
              taskId: (cleanupSummary.finalizedTask?._id || claimedTask._id).toString(),
            }
          : {}),
      },
    },
  };
};

export const getKycCleanupOperationalStatus = () => ({
  ...kycCleanupOperationalState,
  activeSweepRunning: Boolean(defaultWorkerState.activeSweepPromise),
  activeHttpCleanupCount: activeHttpKycCleanups.size,
  shuttingDown: isKycRecoveryShuttingDown,
});

export const getKycCleanupOperationalStatusWithCounts = async () => {
  const base = getKycCleanupOperationalStatus();
  if (mongoose.connection.readyState !== 1) {
    return {
      ...base,
      status: "unavailable",
      unresolvedTaskCount: null,
      failedTaskCount: null,
      stagedTaskCount: null,
      deferredTaskCount: null,
      pendingTaskCount: null,
      deletingUserCount: null,
    };
  }

  try {
    const [
      failedTaskCount,
      stagedTaskCount,
      deferredTaskCount,
      pendingTaskCount,
      deletingUserCount,
    ] = await Promise.all([
      KycCleanupTask.countDocuments({ status: "failed" }),
      KycCleanupTask.countDocuments({ status: "staged" }),
      KycCleanupTask.countDocuments({ status: "deferred" }),
      KycCleanupTask.countDocuments({ status: { $in: ["pending", "in_progress"] } }),
      User.countDocuments({ deletionStatus: "deleting" }),
    ]);
    // Deferred orphaned_upload tasks waiting on an active reference are healthy/safe,
    // not failures; include only non-deferred unresolved counts for failure/pending checks.
    const unresolvedTaskCount = failedTaskCount + stagedTaskCount + pendingTaskCount;

    // Active failures/degradation strictly take precedence over stale historical timed_out flags.
    let derivedStatus = "healthy";
    if (
      failedTaskCount > 0 ||
      stagedTaskCount > 0 ||
      deletingUserCount > 0 ||
      base.lastStatus === "degraded"
    ) {
      derivedStatus = "degraded";
    } else if (base.lastStatus === "timed_out" || base.lastTimedOut) {
      derivedStatus = "timed_out";
    } else if (
      pendingTaskCount > 0 ||
      base.activeSweepRunning ||
      base.activeHttpCleanupCount > 0
    ) {
      derivedStatus = "pending";
    }

    return {
      ...base,
      status: derivedStatus,
      unresolvedTaskCount,
      failedTaskCount,
      stagedTaskCount,
      deferredTaskCount,
      pendingTaskCount,
      deletingUserCount,
    };
  } catch (err) {
    return {
      ...base,
      status: "unavailable",
      unresolvedTaskCount: null,
      failedTaskCount: null,
      stagedTaskCount: null,
      deferredTaskCount: null,
      pendingTaskCount: null,
      deletingUserCount: null,
      lastError: sanitizeCleanupErrorMessage(err),
    };
  }
};

export const beginKycCleanupShutdown = () => {
  isKycRecoveryShuttingDown = true;
  defaultCleanupWorker?.abortActiveSweep?.();
  for (const tracker of activeHttpKycCleanups) {
    tracker.abortController?.abort();
  }
};

export const resetKycCleanupShutdownState = () => {
  isKycRecoveryShuttingDown = false;
};

/**
 * Waits up to graceMs for any active recovery sweep and in-flight HTTP-triggered
 * KYC cleanup tasks to finish or abort before DB teardown during shutdown.
 */
export const waitForActiveKycCleanupSweep = async (graceMs = 3000) => {
  beginKycCleanupShutdown();
  const pendingPromises = [];
  if (defaultWorkerState.activeSweepPromise) {
    pendingPromises.push(defaultWorkerState.activeSweepPromise.catch(() => null));
  }
  for (const tracker of activeHttpKycCleanups) {
    pendingPromises.push(tracker.promise.catch(() => null));
  }

  if (pendingPromises.length === 0) {
    return { waited: false, completed: true, timedOut: false };
  }

  let timer = null;
  try {
    return await Promise.race([
      Promise.allSettled(pendingPromises).then(() => ({
        waited: true,
        completed: true,
        timedOut: false,
      })),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve({ waited: true, completed: false, timedOut: true }),
          Math.max(10, Number(graceMs) || 3000)
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const recoverOrphanedDeletingUsersWithoutTask = async ({
  claimNow,
  safeLeaseMs,
  signal,
  checkShutdown,
}) => {
  const staleUserCutoff = new Date(claimNow.getTime() - safeLeaseMs);
  const candidates = await User.find({
    deletionStatus: "deleting",
    $or: [
      { deletionRequestedAt: { $lte: staleUserCutoff } },
      // Guard: if deletionRequestedAt is null, wait bounded age on updatedAt instead of unlocking immediately.
      { deletionRequestedAt: null, updatedAt: { $lte: staleUserCutoff } },
    ],
  })
    .select("_id isActive preDeletionIsActive")
    .limit(25)
    .lean();

  let unlockedCount = 0;
  for (const cand of candidates) {
    if (checkShutdown() || signal?.aborted) break;
    const hasActiveTask = await KycCleanupTask.exists({
      farmerId: cand._id,
      scope: "farmer_deletion",
      status: { $in: ["staged", "pending", "in_progress", "failed"] },
    });
    if (hasActiveTask) continue;

    const origActive =
      typeof cand.preDeletionIsActive === "boolean" ? cand.preDeletionIsActive : true;
    const res = await User.updateOne(
      { _id: cand._id, deletionStatus: "deleting" },
      {
        $set: {
          isActive: origActive,
          deletionStatus: "active",
          deletionRequestedAt: null,
          preDeletionIsActive: null,
        },
      }
    );
    if (res?.modifiedCount === 1) {
      unlockedCount += 1;
      console.warn("KYC_CLEANUP_RECOVERED_STALE_USER_LOCK:", {
        farmerId: cand._id.toString(),
      });
    }
  }
  return unlockedCount;
};

const handleClaimedOrphanUploadTask = async ({
  claimed,
  nextClaimToken,
  storage,
  signal,
  checkShutdown,
  deferMs = DEFAULT_ORPHAN_DEFER_MS,
  claimNow = new Date(),
  _afterDeleteOneEntryHook,
}) => {
  const unreferencedEntries = [];
  const referencedEntries = [];

  for (const entry of claimed.documents || []) {
    if (entry.storageDeleted || !entry.storageKey) {
      unreferencedEntries.push(entry);
      continue;
    }
    const stillReferenced = await KycApplication.exists({
      documents: {
        $elemMatch: {
          storageKey: entry.storageKey,
          storageDeleted: { $ne: true },
        },
      },
    });
    if (stillReferenced) {
      referencedEntries.push({
        docId: entry.docId || null,
        docType: entry.docType || "",
        storageKey: entry.storageKey,
        storageDeleted: false,
        lastError: "Deferred: key still referenced by an active KycApplication.",
      });
    } else {
      unreferencedEntries.push(entry);
    }
  }

  const execRes =
    unreferencedEntries.length > 0
      ? await executeStorageCleanupEntries({
          storage,
          entries: unreferencedEntries,
          cleanupTaskId: claimed._id,
          claimToken: nextClaimToken,
          signal,
          checkShutdown,
          _afterDeleteOneEntryHook,
        })
      : {
          deletedKeysSet: new Set(),
          deletedCount: 0,
          failedCount: 0,
          processedEntries: [],
          leaseLost: false,
          aborted: false,
        };

  if (execRes.leaseLost) {
    return { status: "stale" };
  }

  // If active KycApplication references remain and no unreferenced S3 deletes failed,
  // park task cleanly in `deferred` with nextRetryAt rather than marking `failed`.
  if (referencedEntries.length > 0 && execRes.failedCount === 0) {
    const safeDeferMs = Math.max(25, Number(deferMs) || DEFAULT_ORPHAN_DEFER_MS);
    const updatedDeferred = await KycCleanupTask.findOneAndUpdate(
      { _id: claimed._id, claimToken: nextClaimToken },
      {
        $set: {
          status: "deferred",
          documents: referencedEntries,
          claimToken: null,
          claimExpiresAt: null,
          nextRetryAt: new Date(claimNow.getTime() + safeDeferMs),
          lastError:
            "Deferred cleanup: storage key remains referenced by an active KycApplication.",
          completedAt: null,
        },
      },
      { new: true }
    ).lean();
    if (!updatedDeferred) return { status: "stale" };
    return { status: "deferred", aborted: execRes.aborted };
  }

  const combinedEntries = [...execRes.processedEntries, ...referencedEntries];
  const combinedFailures = execRes.failedCount + referencedEntries.length;

  const finalized = await finalizeCleanupTaskState({
    cleanupTaskId: claimed._id,
    claimToken: nextClaimToken,
    entryResults: combinedEntries,
    deletedCount: execRes.deletedCount,
    failedCount: combinedFailures,
  });

  if (!finalized) {
    return { status: "stale" };
  }

  return {
    status: combinedFailures === 0 ? "completed" : "failed",
    aborted: execRes.aborted,
  };
};

/**
 * Factory creating an independent KYC cleanup worker instance with isolated singleflight
 * state and configurable shutdown checks so multi-instance concurrency can be exercised reliably.
 */
export const createKycCleanupWorker = ({
  isShuttingDownFn = () => isKycRecoveryShuttingDown,
  updateGlobalOperationalState = true,
} = {}) => {
  const workerState = {
    activeSweepPromise: null,
    activeAbortController: null,
  };

  const abortActiveSweep = () => {
    workerState.activeAbortController?.abort();
  };

  const runRecovery = async (options = {}) => {
    const {
      limit = 25,
      storage = getKycStorageAdapter(),
      leaseMs = DEFAULT_KYC_CLEANUP_LEASE_MS,
      deferMs = DEFAULT_ORPHAN_DEFER_MS,
      ignoreDeferral = false,
      maxDurationMs = 15_000,
      signal = null,
      skipIfRunning = false,
      _ignoreShutdownForTest = false,
      _forceRestoreFailure = false,
      _forceUserUnlockFailure = false,
      _afterDeleteOneEntryHook = null,
    } = options;

    const checkShutdown = () =>
      Boolean(!_ignoreShutdownForTest && isShuttingDownFn());

    if (checkShutdown()) {
      return {
        skipped: true,
        reason: "shutting_down",
        attempted: 0,
        completed: 0,
        deferred: 0,
        failed: 0,
        abortedLive: 0,
        recoveredLocks: 0,
        timedOut: false,
      };
    }

    if (workerState.activeSweepPromise) {
      if (skipIfRunning) {
        return {
          attempted: 0,
          completed: 0,
          deferred: 0,
          failed: 0,
          abortedLive: 0,
          recoveredLocks: 0,
          timedOut: false,
          skipped: true,
        };
      }
      return workerState.activeSweepPromise;
    }

    const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
    const safeLeaseMs = Math.max(50, Number(leaseMs) || DEFAULT_KYC_CLEANUP_LEASE_MS);
    const safeMaxDurationMs = Math.max(25, Number(maxDurationMs) || 15_000);
    const startedAtMs = Date.now();

    const sweepAbortController = new AbortController();
    workerState.activeAbortController = sweepAbortController;
    const onExternalAbort = () => sweepAbortController.abort();
    if (signal) {
      if (signal.aborted) {
        sweepAbortController.abort();
      } else {
        signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const getNow = () =>
      typeof options.now === "function"
        ? new Date(options.now())
        : options.now
        ? new Date(options.now)
        : new Date();

    const runSweep = async () => {
      let attempted = 0;
      let completed = 0;
      let deferred = 0;
      let failed = 0;
      let abortedLive = 0;
      let recoveredLocks = 0;
      let timedOut = false;
      const seenTaskIds = [];
      const activeSignal = sweepAbortController.signal;

      recoveredLocks = await recoverOrphanedDeletingUsersWithoutTask({
        claimNow: getNow(),
        safeLeaseMs,
        signal: activeSignal,
        checkShutdown,
      });

      for (let i = 0; i < safeLimit; i += 1) {
        if (checkShutdown() || activeSignal.aborted) {
          timedOut = Boolean(activeSignal.aborted);
          break;
        }
        if (Date.now() - startedAtMs >= safeMaxDurationMs) {
          timedOut = true;
          break;
        }

        const claimNow = getNow();
        const nextClaimToken = crypto.randomUUID();
        const nextClaimExpiry = new Date(claimNow.getTime() + safeLeaseMs);
        const staleStagedCutoff = new Date(claimNow.getTime() - safeLeaseMs);

        const eligibilityFilter = {
          ...(seenTaskIds.length > 0 ? { _id: { $nin: seenTaskIds } } : {}),
          $or: [
            { status: { $in: ["pending", "failed"] } },
            ignoreDeferral
              ? { status: "deferred" }
              : {
                  status: "deferred",
                  $or: [
                    { nextRetryAt: { $lte: claimNow } },
                    { nextRetryAt: null },
                  ],
                },
            {
              status: "in_progress",
              $or: [
                { claimExpiresAt: { $lte: claimNow } },
                { claimExpiresAt: null },
              ],
            },
            {
              status: "staged",
              $or: [
                { claimExpiresAt: { $lte: claimNow } },
                { claimExpiresAt: null, updatedAt: { $lte: staleStagedCutoff } },
              ],
            },
          ],
        };

        const claimed = await KycCleanupTask.findOneAndUpdate(
          eligibilityFilter,
          {
            $set: {
              status: "in_progress",
              claimToken: nextClaimToken,
              claimExpiresAt: nextClaimExpiry,
              lastAttemptAt: claimNow,
            },
            $inc: { attemptCount: 1 },
          },
          { sort: { updatedAt: 1 }, new: true }
        ).lean();

        if (!claimed) break;
        seenTaskIds.push(claimed._id);
        attempted += 1;

        if (claimed.scope === "orphaned_upload") {
          const orphanRes = await handleClaimedOrphanUploadTask({
            claimed,
            nextClaimToken,
            storage,
            signal: activeSignal,
            checkShutdown,
            deferMs,
            claimNow,
            _afterDeleteOneEntryHook,
          });
          if (orphanRes.status === "completed") completed += 1;
          else if (orphanRes.status === "deferred") deferred += 1;
          else if (orphanRes.status === "failed") failed += 1;
          if (orphanRes.aborted || checkShutdown()) {
            timedOut = Boolean(activeSignal.aborted);
            break;
          }
          continue;
        }

        // Safety invariant: never delete storage objects if User or KycApplication still exists in DB.
        const [survivingUser, survivingApp] = await Promise.all([
          User.findById(claimed.farmerId)
            .select("_id deletionStatus isActive preDeletionIsActive")
            .lean(),
          KycApplication.findOne({ farmer: claimed.farmerId }).select("_id").lean(),
        ]);

        if (survivingUser || survivingApp) {
          abortedLive += 1;
          console.warn("KYC_CLEANUP_RECOVERY_ABORTED_LIVE_RECORD:", {
            farmerId: claimed.farmerId?.toString?.() || null,
            cleanupTaskId: claimed._id.toString(),
            hasSurvivingUser: Boolean(survivingUser),
            hasSurvivingApp: Boolean(survivingApp),
          });

          let appAvailable = Boolean(survivingApp);
          if (!survivingApp && claimed.applicationSnapshot) {
            appAvailable = await restoreApplicationSnapshot({
              deletedAppDoc: claimed.applicationSnapshot,
              farmerId: claimed.farmerId,
              _forceFailure: _forceRestoreFailure,
            });
          }

          let userUnlocked = true;
          if (survivingUser && survivingUser.deletionStatus === "deleting" && appAvailable) {
            userUnlocked = await releaseStandaloneUserDeletionLock({
              claimedUser: survivingUser,
              farmerId: claimed.farmerId,
              fallbackTask: claimed,
              _forceFailure: _forceUserUnlockFailure,
            });
          }

          if (appAvailable && userUnlocked) {
            await KycCleanupTask.deleteOne({
              _id: claimed._id,
              claimToken: nextClaimToken,
            });
          } else {
            failed += 1;
            await KycCleanupTask.findOneAndUpdate(
              { _id: claimed._id, claimToken: nextClaimToken },
              {
                $set: {
                  status: "staged",
                  claimToken: null,
                  claimExpiresAt: new Date(
                    claimNow.getTime() + Math.min(safeLeaseMs, 2000)
                  ),
                  lastError: !appAvailable
                    ? "Failed restoring application snapshot; deferred for retry."
                    : "Failed releasing farmer deletion lock; deferred for retry.",
                },
              }
            );
          }
          continue;
        }

        const remainingEntries = Array.isArray(claimed.documents)
          ? claimed.documents
          : [];

        const execRes = await executeStorageCleanupEntries({
          storage,
          entries: remainingEntries,
          cleanupTaskId: claimed._id,
          claimToken: nextClaimToken,
          signal: activeSignal,
          checkShutdown,
          _afterDeleteOneEntryHook,
        });

        if (execRes.leaseLost) {
          console.warn("KYC_CLEANUP_RECOVERY_STALE_CLAIM:", {
            farmerId: claimed.farmerId?.toString?.() || null,
            cleanupTaskId: claimed._id.toString(),
          });
          continue;
        }

        const finalized = await finalizeCleanupTaskState({
          cleanupTaskId: claimed._id,
          claimToken: nextClaimToken,
          entryResults: execRes.processedEntries,
          deletedCount: execRes.deletedCount,
          failedCount: execRes.failedCount,
        });

        if (!finalized) {
          console.warn("KYC_CLEANUP_RECOVERY_STALE_CLAIM:", {
            farmerId: claimed.farmerId?.toString?.() || null,
            cleanupTaskId: claimed._id.toString(),
          });
          continue;
        }

        if (execRes.failedCount === 0) {
          completed += 1;
        } else {
          failed += 1;
        }

        if (execRes.aborted || checkShutdown()) {
          timedOut = Boolean(activeSignal.aborted);
          break;
        }
      }

      if (updateGlobalOperationalState) {
        const remainingDegradedCount = await KycCleanupTask.countDocuments({
          status: { $in: ["failed", "staged"] },
        });
        const durationMs = Date.now() - startedAtMs;
        kycCleanupOperationalState.initialized = true;
        kycCleanupOperationalState.lastRunAt = new Date().toISOString();
        kycCleanupOperationalState.lastDurationMs = durationMs;
        kycCleanupOperationalState.lastAttempted = attempted;
        kycCleanupOperationalState.lastCompleted = completed;
        kycCleanupOperationalState.lastDeferred = deferred;
        kycCleanupOperationalState.lastFailed = failed;
        kycCleanupOperationalState.lastAbortedLive = abortedLive;
        kycCleanupOperationalState.lastTimedOut = timedOut;
        // Current failed/degraded state takes precedence over timed_out
        kycCleanupOperationalState.lastStatus =
          failed > 0 || remainingDegradedCount > 0
            ? "degraded"
            : timedOut
            ? "timed_out"
            : "ok";
        kycCleanupOperationalState.lastError =
          failed > 0 || remainingDegradedCount > 0
            ? `${Math.max(failed, remainingDegradedCount)} KYC cleanup task(s) remain unresolved.`
            : "";
      }

      return {
        attempted,
        completed,
        deferred,
        failed,
        abortedLive,
        recoveredLocks,
        timedOut,
      };
    };

    const promise = runSweep().catch((err) => {
      if (updateGlobalOperationalState) {
        kycCleanupOperationalState.initialized = true;
        kycCleanupOperationalState.lastRunAt = new Date().toISOString();
        kycCleanupOperationalState.lastStatus = "degraded";
        kycCleanupOperationalState.lastError = sanitizeCleanupErrorMessage(err);
      }
      throw err;
    });

    workerState.activeSweepPromise = promise;
    try {
      return await promise;
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onExternalAbort);
      }
      if (workerState.activeAbortController === sweepAbortController) {
        workerState.activeAbortController = null;
      }
      if (workerState.activeSweepPromise === promise) {
        workerState.activeSweepPromise = null;
      }
    }
  };

  return {
    recoverPendingKycCleanupTasks: runRecovery,
    abortActiveSweep,
    isRunning: () => Boolean(workerState.activeSweepPromise),
  };
};

const defaultWorkerState = {
  activeSweepPromise: null,
};

const defaultCleanupWorker = createKycCleanupWorker({
  updateGlobalOperationalState: true,
});

/**
 * Recoverable lease-based runner for pending, failed, expired in_progress,
 * orphaned staged tasks, and unreferenced upload cleanup tasks.
 */
export const recoverPendingKycCleanupTasks = async (options = {}) => {
  const promise = defaultCleanupWorker.recoverPendingKycCleanupTasks(options);
  defaultWorkerState.activeSweepPromise = promise;
  try {
    return await promise;
  } finally {
    if (defaultWorkerState.activeSweepPromise === promise) {
      defaultWorkerState.activeSweepPromise = null;
    }
  }
};

/**
 * Bounded startup recovery for pending/failed/expired KYC storage cleanup tasks.
 * Aborts cleanly on budget expiry so HTTP boot never hangs during storage outages.
 */
export const runBoundedKycCleanupRecovery = async (options = {}) => {
  const budgetMs = Math.max(
    50,
    Number(options.timeoutMs ?? process.env.STARTUP_RECOVERY_TIMEOUT_MS) || 5000
  );
  const abortController = new AbortController();
  let timeoutHandle = null;

  const recoveryPromise = recoverPendingKycCleanupTasks({
    limit: options.limit || 25,
    storage: options.storage || getKycStorageAdapter(),
    leaseMs: options.leaseMs ?? DEFAULT_KYC_CLEANUP_LEASE_MS,
    now: options.now,
    maxDurationMs: options.maxDurationMs ?? Math.max(25, budgetMs - 25),
    signal: abortController.signal,
  });

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      abortController.abort();
      kycCleanupOperationalState.initialized = true;
      kycCleanupOperationalState.lastRunAt = new Date().toISOString();
      kycCleanupOperationalState.lastStatus = "timed_out";
      kycCleanupOperationalState.lastTimedOut = true;
      const err = new Error(
        `Startup KYC cleanup recovery exceeded ${budgetMs}ms budget`
      );
      err.code = "STARTUP_KYC_CLEANUP_TIMEOUT";
      reject(err);
    }, budgetMs);
    timeoutHandle.unref?.();
  });

  try {
    const res = await Promise.race([recoveryPromise, timeoutPromise]);
    if (res?.attempted > 0 || res?.recoveredLocks > 0 || res?.timedOut) {
      console.log(
        `KYC cleanup boot recovery: ${res.completed}/${res.attempted} completed, ${res.failed} failed, abortedLive=${res.abortedLive || 0}, recoveredLocks=${res.recoveredLocks || 0}, timedOut=${Boolean(res.timedOut)}`
      );
    }
    return {
      ...res,
      timedOut: Boolean(res?.timedOut),
      backgroundPromise: recoveryPromise,
    };
  } catch (err) {
    console.warn("KYC cleanup boot recovery warning:", err.message);
    return {
      attempted: 0,
      completed: 0,
      failed: 0,
      abortedLive: 0,
      recoveredLocks: 0,
      timedOut: true,
      error: sanitizeCleanupErrorMessage(err),
      backgroundPromise: recoveryPromise,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
};

// @desc    Retry pending/failed KYC storage cleanup tasks
// @route   POST /api/admin/kyc/cleanup/retry
// @access  Private/Admin
export const retryPendingKycCleanupTasks = async (req, res) => {
  try {
    if (isKycRecoveryShuttingDown) {
      return res.status(503).json({
        message: "Server is shutting down; cleanup retry rejected.",
        skipped: true,
        reason: "shutting_down",
      });
    }
    const summary = await recoverPendingKycCleanupTasks({
      limit: req.body?.limit || 25,
    });
    return res.json({
      message: "KYC cleanup recovery run finished.",
      ...summary,
    });
  } catch (err) {
    console.error("Retry KYC Cleanup Tasks Error:", err.message);
    return res.status(500).json({ message: "Failed to retry pending KYC storage cleanup." });
  }
};
