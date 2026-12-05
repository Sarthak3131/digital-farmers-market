import crypto from "node:crypto";
import mongoose from "mongoose";
import User, { resolveKycStatus } from "../models/User.js";
import KycApplication, { isValidMaskedPan } from "../models/KycApplication.js";
import KycCleanupTask from "../models/KycCleanupTask.js";
import { detectAndValidateKycFileContent } from "../middleware/kycUpload.js";
import { getKycStorageAdapter } from "../services/s3KycStorage.js";
import { isTransactionSupportedTopology } from "./orderController.js";

const ALLOWED_DOC_TYPES = new Set(["identity_proof", "land_record", "pan_card", "kcc"]);

const ALLOWLISTED_KYC_BODY_FIELDS = new Set([
  "docType",
  "fullName",
  "phone",
  "dob",
  "panMasked",
  "farmName",
  "farmSizeAcres",
  "primaryCrop",
  "farmAddress",
]);

/**
 * Strips private storage keys, admin internal refs, and URLs before returning KYC data.
 */
export const formatSafeKycDocument = (doc) => ({
  _id: doc._id,
  docType: doc.docType,
  originalName: doc.originalName || "",
  mimeType: doc.mimeType,
  sizeBytes: doc.sizeBytes,
  status: doc.status || "pending",
  isActive: doc.isActive !== false,
  storageDeleted: Boolean(doc.storageDeleted),
  supersededAt: doc.supersededAt || null,
  uploadedAt: doc.uploadedAt,
});

export const formatSafeKycApplication = (app) => {
  if (!app) return null;
  return {
    _id: app._id,
    status: app.status,
    applicantDetails: app.applicantDetails || {},
    documents: Array.isArray(app.documents) ? app.documents.map(formatSafeKycDocument) : [],
    submittedAt: app.submittedAt,
    reviewedAt: app.reviewedAt || null,
    rejectionReason: app.rejectionReason || "",
    decisionHistory: Array.isArray(app.decisionHistory)
      ? app.decisionHistory.map((entry) => ({
          decision: entry.decision,
          reason: entry.reason || "",
          reviewedAt: entry.reviewedAt,
        }))
      : [],
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
};

const parseAndValidateApplicantDetails = (body, farmer) => {
  const fullNameRaw =
    body.fullName !== undefined ? body.fullName : farmer.name || "";
  if (typeof fullNameRaw !== "string" || fullNameRaw.trim().length < 2 || fullNameRaw.trim().length > 120) {
    return { error: "fullName must be between 2 and 120 characters." };
  }

  const phoneRaw = body.phone !== undefined ? body.phone : farmer.phone || "";
  if (typeof phoneRaw !== "string") {
    return { error: "phone must be a string." };
  }
  const phoneTrimmed = phoneRaw.trim();
  const phoneDigits = phoneTrimmed.replace(/\D/g, "");
  if (
    !phoneTrimmed ||
    !/^\+?[\d\s\-()]{7,20}$/.test(phoneTrimmed) ||
    phoneDigits.length < 10 ||
    phoneDigits.length > 15
  ) {
    return {
      error: "A valid phone number (10 to 15 digits) is required on your profile or KYC submission.",
    };
  }

  let panMasked = "";
  if (body.panMasked !== undefined) {
    if (typeof body.panMasked !== "string") {
      return { error: "panMasked must be a string." };
    }
    const candidate = body.panMasked.trim().toUpperCase();
    if (!isValidMaskedPan(candidate)) {
      return {
        error: "panMasked must be masked (e.g. ABCDE****F) and must not contain raw PAN digits.",
      };
    }
    panMasked = candidate;
  }

  let dob = null;
  if (body.dob !== undefined && body.dob !== null && body.dob !== "") {
    const parsedDob = new Date(body.dob);
    if (Number.isNaN(parsedDob.getTime()) || parsedDob > new Date()) {
      return { error: "dob must be a valid past date." };
    }
    dob = parsedDob;
  }

  const farmNameRaw = body.farmName !== undefined ? body.farmName : farmer.farmName || "";
  if (typeof farmNameRaw !== "string" || farmNameRaw.trim().length > 120) {
    return { error: "farmName must not exceed 120 characters." };
  }

  let farmSizeAcres = farmer.farmSizeAcres ?? null;
  if (body.farmSizeAcres !== undefined) {
    if (body.farmSizeAcres === null || String(body.farmSizeAcres).trim() === "") {
      farmSizeAcres = null;
    } else {
      const parsed = Number(String(body.farmSizeAcres).trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
        return { error: "farmSizeAcres must be a number between 0 and 100000." };
      }
      farmSizeAcres = parsed;
    }
  }

  const primaryCropRaw =
    body.primaryCrop !== undefined
      ? body.primaryCrop
      : Array.isArray(farmer.primaryCrops) && farmer.primaryCrops.length > 0
      ? farmer.primaryCrops[0]
      : "";
  if (typeof primaryCropRaw !== "string" || primaryCropRaw.trim().length > 80) {
    return { error: "primaryCrop must not exceed 80 characters." };
  }

  let addrInput = farmer.farmAddress || {};
  if (body.farmAddress !== undefined) {
    if (typeof body.farmAddress === "string") {
      try {
        addrInput = JSON.parse(body.farmAddress);
      } catch {
        return { error: "farmAddress must be a valid JSON object." };
      }
    } else if (body.farmAddress && typeof body.farmAddress === "object" && !Array.isArray(body.farmAddress)) {
      addrInput = body.farmAddress;
    } else {
      return { error: "farmAddress must be an object." };
    }
  }

  const farmAddress = {
    street: typeof addrInput.street === "string" ? addrInput.street.trim().slice(0, 150) : "",
    city: typeof addrInput.city === "string" ? addrInput.city.trim().slice(0, 80) : "",
    state: typeof addrInput.state === "string" ? addrInput.state.trim().slice(0, 80) : "",
    pincode: typeof addrInput.pincode === "string" ? addrInput.pincode.trim().slice(0, 12) : "",
  };
  if (farmAddress.pincode && !/^\d{6}$/.test(farmAddress.pincode)) {
    return { error: "farmAddress.pincode must be a valid 6-digit postal code." };
  }

  return {
    value: {
      fullName: fullNameRaw.trim(),
      phone: phoneTrimmed,
      dob,
      panMasked,
      farmName: farmNameRaw.trim(),
      farmSizeAcres,
      primaryCrop: primaryCropRaw.trim(),
      farmAddress,
    },
  };
};

const buildSupersededDocuments = (existingDocs = [], now = new Date()) =>
  Array.isArray(existingDocs)
    ? existingDocs.map((doc) => ({
        _id: doc._id || new mongoose.Types.ObjectId(),
        docType: doc.docType,
        storageKey: doc.storageDeleted ? "" : doc.storageKey || "",
        originalName: doc.originalName || "",
        mimeType: doc.mimeType,
        sizeBytes: doc.sizeBytes,
        status: "rejected",
        isActive: false,
        supersededAt: doc.supersededAt || now,
        storageDeleted: Boolean(doc.storageDeleted),
        uploadedAt: doc.uploadedAt || now,
      }))
    : [];

const buildResubmissionUpdate = ({ existingDocs, newDocumentEntry, applicantDetails, now }) => ({
  $set: {
    status: "pending_review",
    applicantDetails,
    documents: [newDocumentEntry, ...buildSupersededDocuments(existingDocs, now)],
    submittedAt: now,
    reviewedBy: null,
    reviewedAt: null,
    rejectionReason: "",
  },
  $push: {
    decisionHistory: {
      decision: "pending_review",
      reason: "Resubmitted by farmer",
      reviewedBy: null,
      reviewedAt: now,
    },
  },
});

const REDACT_SENSITIVE_LOG_PATTERNS = [
  /https?:\/\/\S+/gi,
  /s3:\/\/\S+/gi,
  /\bkyc\/[a-zA-Z0-9._/-]+/gi,
  /\b(?:AKIA|ASIA)[A-Z0-9]{8,}\b/g,
  /\b[A-Z]{5}\d{4}[A-Z]\b/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:X-Amz-[A-Za-z-]+|Authorization|Cookie|secretAccessKey|accessKeyId)\s*[:=]\s*\S+/gi,
];

const sanitizeClassificationToken = (value, maxLen = 64) => {
  if (value === undefined || value === null) return null;
  let str = String(value).trim();
  for (const pattern of REDACT_SENSITIVE_LOG_PATTERNS) {
    str = str.replace(pattern, "");
  }
  str = str.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, maxLen);
  return str || null;
};

const normalizeSafeHttpStatus = (rawStatus) =>
  Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
    ? rawStatus
    : null;

const extractSafeErrorMetadata = (err) => {
  const errorName = sanitizeClassificationToken(err?.name, 64) || "Error";
  const errorCode = sanitizeClassificationToken(err?.code, 64);
  const rawStatus =
    err?.statusCode ?? err?.$metadata?.httpStatusCode ?? err?.status ?? null;
  const httpStatus = normalizeSafeHttpStatus(rawStatus);

  return {
    errorName,
    ...(errorCode ? { errorCode } : {}),
    ...(httpStatus !== null ? { httpStatus } : {}),
  };
};

const sanitizeOrphanCleanupError = (
  err,
  fallbackMessage = "Orphan upload S3 cleanup failed."
) => {
  const meta = extractSafeErrorMetadata(err);
  const details = [
    meta.errorName,
    meta.errorCode ? `code=${meta.errorCode}` : null,
    meta.httpStatus !== null ? `status=${meta.httpStatus}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return details ? `${fallbackMessage} (${details})`.slice(0, 280) : fallbackMessage;
};

const buildSafeKycErrorLog = (err, fallbackMessage) => ({
  ...extractSafeErrorMetadata(err),
  message: fallbackMessage,
});

const assertFarmerNotDeleting = async (farmerId, session = null) => {
  const query = User.findById(farmerId).select("_id role deletionStatus");
  if (session) query.session(session);
  const currentFarmer = await query.lean();
  if (
    !currentFarmer ||
    currentFarmer.role !== "farmer" ||
    currentFarmer.deletionStatus === "deleting"
  ) {
    const deletingErr = new Error(
      "Account deletion is in progress; KYC application cannot be submitted."
    );
    deletingErr.statusCode = 409;
    deletingErr.code = "FARMER_DELETION_IN_PROGRESS";
    throw deletingErr;
  }
};

const syncFarmerPendingKycStatus = async (farmerId, session = null) => {
  const options = session ? { session } : undefined;
  const userUpdateRes = await User.updateOne(
    { _id: farmerId, role: "farmer", deletionStatus: { $ne: "deleting" } },
    { $set: { kycStatus: "pending_review", isVerified: false } },
    options
  );
  if (!userUpdateRes || userUpdateRes.matchedCount !== 1) {
    await assertFarmerNotDeleting(farmerId, session);
    const syncErr = new Error("Failed to synchronize farmer KYC status on User record.");
    syncErr.statusCode = 500;
    throw syncErr;
  }
};

// @desc    Submit authenticated farmer's KYC application & upload one private document to S3
// @route   POST /api/farmer/kyc
// @access  Private (Farmer only)
export const submitMyKycDocument = async (req, res) => {
  if (process.env.NODE_ENV === "production" && !isTransactionSupportedTopology()) {
    return res.status(503).json({
      message:
        "KYC submissions require a transaction-capable MongoDB replica set in production.",
      code: "REPLICA_SET_REQUIRED",
    });
  }

  const storage = getKycStorageAdapter();
  const body = req.body || {};

  // Strictly reject client-supplied storage keys, file paths, governance fields, or raw IDs
  const receivedKeys = Object.keys(body);
  const disallowedKeys = receivedKeys.filter((k) => !ALLOWLISTED_KYC_BODY_FIELDS.has(k));
  if (disallowedKeys.length > 0) {
    return res.status(400).json({
      message: `Unsupported or restricted KYC field(s): ${disallowedKeys.join(", ")}.`,
    });
  }

  if (!req.file) {
    return res.status(400).json({ message: "Please attach one document under the 'document' field." });
  }

  const docType = body.docType === undefined ? "identity_proof" : String(body.docType).trim();
  if (!ALLOWED_DOC_TYPES.has(docType)) {
    return res.status(400).json({
      message: "Invalid docType. Allowed types: identity_proof, land_record, pan_card, kcc.",
    });
  }

  let farmer;
  let existingApp;
  try {
    [farmer, existingApp] = await Promise.all([
      User.findById(req.user._id).lean(),
      KycApplication.findOne({ farmer: req.user._id }).lean(),
    ]);
  } catch (err) {
    console.error("KYC precheck DB error:", {
      farmerId: req.user._id.toString(),
      ...buildSafeKycErrorLog(err, "Unable to verify KYC application state."),
    });
    return res.status(500).json({ message: "Unable to verify KYC application state." });
  }

  if (!farmer || farmer.role !== "farmer") {
    return res.status(404).json({ message: "Farmer account not found." });
  }

  if (farmer.deletionStatus === "deleting") {
    return res.status(409).json({
      message: "Account deletion is in progress; KYC documents cannot be submitted.",
    });
  }

  if (
    farmer.isVerified ||
    existingApp?.status === "pending_review" ||
    existingApp?.status === "verified"
  ) {
    return res.status(409).json({
      message: "A KYC application is already pending review or verified.",
    });
  }

  const applicantRes = parseAndValidateApplicantDetails(body, farmer);
  if (applicantRes.error) {
    return res.status(400).json({ message: applicantRes.error });
  }

  const contentValidation = await detectAndValidateKycFileContent(req.file);
  if (contentValidation.error) {
    return res.status(400).json({ message: contentValidation.error });
  }

  const newDocId = new mongoose.Types.ObjectId();
  const storageKey = `kyc/${req.user._id.toString()}/${crypto.randomUUID()}.${contentValidation.extension}`;
  const now = new Date();

  const newDocumentEntry = {
    _id: newDocId,
    docType,
    storageKey,
    originalName: contentValidation.sanitizedOriginalName,
    mimeType: contentValidation.mimeType,
    sizeBytes: contentValidation.sizeBytes,
    status: "pending",
    isActive: true,
    supersededAt: null,
    storageDeleted: false,
    uploadedAt: now,
  };

  // Step 1: Upload directly from memory buffer to private S3 bucket
  try {
    await storage.uploadPrivateObject({
      key: storageKey,
      body: req.file.buffer,
      contentType: contentValidation.mimeType,
    });
  } catch (uploadErr) {
    console.error("KYC S3 upload failed:", {
      farmerId: req.user._id.toString(),
      statusCode: normalizeSafeHttpStatus(uploadErr?.statusCode) ?? 502,
      ...buildSafeKycErrorLog(uploadErr, "KYC S3 upload failed."),
    });
    return res.status(uploadErr.statusCode === 503 ? 503 : 502).json({
      message:
        uploadErr.statusCode === 503
          ? "KYC document storage is currently unavailable."
          : "Failed to upload document to secure storage. Please try again.",
    });
  }

  // Step 2: Persist KycApplication and synchronize User.kycStatus (with compensating S3 delete on failure)
  let savedApp = null;
  let session = null;
  let safeToDeleteUploadedS3Object = true;
  const previousRejectedKeys =
    existingApp?.status === "rejected" && Array.isArray(existingApp.documents)
      ? existingApp.documents
          .filter((d) => d?.storageKey && !d.storageDeleted)
          .map((d) => d.storageKey)
      : [];

  try {
    const supportsTxn = isTransactionSupportedTopology();
    if (process.env.NODE_ENV === "production" && !supportsTxn) {
      const topoErr = new Error(
        "KYC submissions require a transaction-capable MongoDB replica set in production."
      );
      topoErr.statusCode = 503;
      topoErr.code = "REPLICA_SET_REQUIRED";
      throw topoErr;
    }

    if (supportsTxn) {
      session = await mongoose.startSession();
      await session.withTransaction(async () => {
        await assertFarmerNotDeleting(req.user._id, session);
        if (existingApp) {
          savedApp = await KycApplication.findOneAndUpdate(
            { _id: existingApp._id, farmer: req.user._id, status: "rejected" },
            buildResubmissionUpdate({
              existingDocs: existingApp.documents,
              newDocumentEntry,
              applicantDetails: applicantRes.value,
              now,
            }),
            { new: true, runValidators: true, session }
          );
          if (!savedApp) {
            const conflictErr = new Error("KYC application status changed concurrently.");
            conflictErr.statusCode = 409;
            throw conflictErr;
          }
        } else {
          const created = await KycApplication.create(
            [
              {
                farmer: req.user._id,
                status: "pending_review",
                applicantDetails: applicantRes.value,
                documents: [newDocumentEntry],
                submittedAt: now,
                decisionHistory: [
                  {
                    decision: "pending_review",
                    reason: "Submitted by farmer",
                    reviewedAt: now,
                  },
                ],
              },
            ],
            { session }
          );
          savedApp = created[0];
        }

        await syncFarmerPendingKycStatus(req.user._id, session);
      });
    } else {
      await assertFarmerNotDeleting(req.user._id);
      if (existingApp) {
        savedApp = await KycApplication.findOneAndUpdate(
          { _id: existingApp._id, farmer: req.user._id, status: "rejected" },
          buildResubmissionUpdate({
            existingDocs: existingApp.documents,
            newDocumentEntry,
            applicantDetails: applicantRes.value,
            now,
          }),
          { new: true, runValidators: true }
        );
        if (!savedApp) {
          const conflictErr = new Error("KYC application status changed concurrently.");
          conflictErr.statusCode = 409;
          throw conflictErr;
        }
        safeToDeleteUploadedS3Object = false;
      } else {
        savedApp = await KycApplication.create({
          farmer: req.user._id,
          status: "pending_review",
          applicantDetails: applicantRes.value,
          documents: [newDocumentEntry],
          submittedAt: now,
          decisionHistory: [
            {
              decision: "pending_review",
              reason: "Submitted by farmer",
              reviewedAt: now,
            },
          ],
        });
        safeToDeleteUploadedS3Object = false;
      }

      try {
        await syncFarmerPendingKycStatus(req.user._id);
      } catch (userSyncErr) {
        // Restore standalone KYC record cleanly so User and KycApplication cannot diverge
        if (!existingApp && savedApp?._id) {
          try {
            const delRes = await KycApplication.deleteOne({ _id: savedApp._id });
            if (delRes?.deletedCount === 1 || !(await KycApplication.exists({ _id: savedApp._id }))) {
              safeToDeleteUploadedS3Object = true;
            } else {
              console.error("KYC_STANDALONE_COMPENSATION_FAILED:", {
                farmerId: req.user._id.toString(),
                applicationId: savedApp._id.toString(),
                operation: "delete_created_kyc_application",
                message: "Expected 1 deleted application during compensation.",
              });
            }
          } catch (compErr) {
            console.error("KYC_STANDALONE_COMPENSATION_FAILED:", {
              farmerId: req.user._id.toString(),
              applicationId: savedApp._id.toString(),
              operation: "delete_created_kyc_application",
              ...buildSafeKycErrorLog(compErr, "Standalone KYC compensation failed."),
            });
          }
        } else if (existingApp) {
          try {
            const restoreRes = await KycApplication.updateOne(
              { _id: existingApp._id, farmer: req.user._id },
              {
                $set: {
                  status: existingApp.status,
                  applicantDetails: existingApp.applicantDetails,
                  documents: existingApp.documents,
                  submittedAt: existingApp.submittedAt,
                  reviewedBy: existingApp.reviewedBy ?? null,
                  reviewedAt: existingApp.reviewedAt ?? null,
                  rejectionReason: existingApp.rejectionReason || "",
                  decisionHistory: existingApp.decisionHistory || [],
                },
              }
            );
            if (restoreRes?.matchedCount === 1) {
              const stillHasKey = await KycApplication.exists({
                _id: existingApp._id,
                "documents.storageKey": storageKey,
              }).catch(() => true);
              if (!stillHasKey) {
                safeToDeleteUploadedS3Object = true;
              }
            } else {
              console.error("KYC_STANDALONE_COMPENSATION_FAILED:", {
                farmerId: req.user._id.toString(),
                applicationId: existingApp._id.toString(),
                operation: "restore_rejected_kyc_application",
                message: "Expected 1 matched application during compensation restore.",
              });
            }
          } catch (compErr) {
            console.error("KYC_STANDALONE_COMPENSATION_FAILED:", {
              farmerId: req.user._id.toString(),
              applicationId: existingApp._id.toString(),
              operation: "restore_rejected_kyc_application",
              ...buildSafeKycErrorLog(compErr, "Standalone KYC compensation restore failed."),
            });
          }
        }
        throw userSyncErr;
      }
    }
  } catch (dbErr) {
    // Only delete S3 object when DB rollback guaranteed no KycApplication references it
    const stillReferencedInDb = await KycApplication.exists({
      documents: {
        $elemMatch: {
          storageKey,
          storageDeleted: { $ne: true },
        },
      },
    }).catch(() => true);

    if (!safeToDeleteUploadedS3Object || stillReferencedInDb) {
      console.warn("KYC_ORPHAN_CLEANUP_DEFERRED_ACTIVE_REF:", {
        farmerId: req.user._id.toString(),
        docId: newDocId.toString(),
      });
      try {
        await KycCleanupTask.create({
          farmerId: req.user._id,
          applicationId: savedApp?._id || existingApp?._id || null,
          scope: "orphaned_upload",
          status: "deferred",
          nextRetryAt: new Date(Date.now() + 300_000),
          claimToken: null,
          claimExpiresAt: null,
          documents: [
            {
              docId: newDocId,
              docType,
              storageKey,
              storageDeleted: false,
              lastError: "Deferred S3 cleanup because a KycApplication still references the key.",
            },
          ],
          attemptCount: 0,
          lastAttemptAt: null,
          lastError: "Deferred S3 cleanup while DB compensation or application reference persists.",
        });
      } catch (deferPersistErr) {
        console.error("KYC_ORPHAN_TASK_PERSIST_FAILED:", {
          farmerId: req.user._id.toString(),
          docId: newDocId.toString(),
          ...buildSafeKycErrorLog(
            deferPersistErr,
            "Failed to persist deferred KYC cleanup task."
          ),
        });
      }
    } else {
      try {
        await storage.deletePrivateObject({ key: storageKey });
      } catch (cleanupErr) {
        const safeCleanupMsg = sanitizeOrphanCleanupError(
          cleanupErr,
          "Compensating orphan S3 cleanup failed."
        );
        console.error("KYC_ORPHAN_CLEANUP_FAILED:", {
          farmerId: req.user._id.toString(),
          docId: newDocId.toString(),
          ...buildSafeKycErrorLog(
            cleanupErr,
            "Compensating orphan S3 cleanup failed."
          ),
        });
        try {
          await KycCleanupTask.create({
            farmerId: req.user._id,
            applicationId: savedApp?._id || existingApp?._id || null,
            scope: "orphaned_upload",
            status: "failed",
            claimToken: null,
            claimExpiresAt: null,
            documents: [
              {
                docId: newDocId,
                docType,
                storageKey,
                storageDeleted: false,
                lastError: safeCleanupMsg,
              },
            ],
            attemptCount: 1,
            lastAttemptAt: new Date(),
            lastError: "Compensating S3 deletion failed after aborted KYC submission.",
          });
        } catch (persistErr) {
          console.error("KYC_ORPHAN_TASK_PERSIST_FAILED:", {
            farmerId: req.user._id.toString(),
            docId: newDocId.toString(),
            ...buildSafeKycErrorLog(
              persistErr,
              "Failed to persist orphan KYC cleanup task."
            ),
          });
        }
      }
    }

    if (dbErr.statusCode === 503) {
      return res.status(503).json({
        message: dbErr.message,
        ...(dbErr.code ? { code: dbErr.code } : {}),
      });
    }

    if (dbErr.statusCode === 409 || dbErr.code === 11000) {
      return res.status(409).json({
        message:
          dbErr.code === "FARMER_DELETION_IN_PROGRESS"
            ? dbErr.message
            : "A KYC application is already pending review or verified.",
      });
    }
    if (dbErr.name === "ValidationError") {
      return res.status(400).json({ message: dbErr.message });
    }
    console.error("KYC database save failed:", {
      farmerId: req.user._id.toString(),
      ...buildSafeKycErrorLog(dbErr, "Failed to persist KYC database record."),
    });
    return res.status(500).json({ message: "Failed to save KYC application record." });
  } finally {
    if (session) {
      await session.endSession();
    }
  }

  // Best-effort cleanup of superseded rejected S3 objects after successful resubmission,
  // clearing deleted storage references while preserving historical rejected metadata.
  const deletedOldKeys = [];
  for (const oldKey of previousRejectedKeys) {
    if (oldKey && oldKey !== storageKey) {
      try {
        await storage.deletePrivateObject({ key: oldKey });
        deletedOldKeys.push(oldKey);
      } catch (oldCleanupErr) {
        console.error("KYC_SUPERSEDED_OBJECT_DELETE_FAILED:", {
          farmerId: req.user._id.toString(),
          applicationId: savedApp._id.toString(),
          operation: "delete_superseded_s3_object",
          ...buildSafeKycErrorLog(
            oldCleanupErr,
            "Superseded KYC S3 object deletion failed."
          ),
        });
      }
    }
  }

  if (deletedOldKeys.length > 0 && savedApp?._id) {
    try {
      await KycApplication.updateOne(
        { _id: savedApp._id, farmer: req.user._id },
        {
          $set: {
            "documents.$[superseded].storageKey": "",
            "documents.$[superseded].storageDeleted": true,
          },
        },
        {
          arrayFilters: [
            {
              "superseded.isActive": false,
              "superseded.storageKey": { $in: deletedOldKeys },
            },
          ],
        }
      );
      if (Array.isArray(savedApp.documents)) {
        for (const doc of savedApp.documents) {
          if (doc && doc.isActive === false && deletedOldKeys.includes(doc.storageKey)) {
            doc.storageKey = "";
            doc.storageDeleted = true;
          }
        }
      }
    } catch (markErr) {
      console.error("KYC_SUPERSEDED_STORAGE_MARK_FAILED:", {
        farmerId: req.user._id.toString(),
        applicationId: savedApp._id.toString(),
        operation: "clear_deleted_superseded_storage_ref",
        ...buildSafeKycErrorLog(
          markErr,
          "Failed to clear superseded KYC storage reference."
        ),
      });
    }
  }

  return res.status(existingApp ? 200 : 201).json({
    message: existingApp
      ? "KYC application resubmitted for review."
      : "KYC application submitted for review.",
    kycStatus: "pending_review",
    isVerified: false,
    application: formatSafeKycApplication(savedApp),
  });
};

// @desc    Get authenticated farmer's own KYC status and safe metadata
// @route   GET /api/farmer/kyc
// @access  Private (Farmer only)
export const getMyKycApplication = async (req, res) => {
  try {
    const [user, app] = await Promise.all([
      User.findById(req.user._id).select("isVerified kycStatus").lean(),
      KycApplication.findOne({ farmer: req.user._id }).lean(),
    ]);

    if (!user) {
      return res.status(404).json({ message: "Farmer account not found." });
    }

    const kycStatus = resolveKycStatus(user);

    if (!app) {
      return res.json({
        status: kycStatus,
        isVerified: Boolean(user.isVerified),
        kycStatus,
        application: null,
      });
    }

    return res.json({
      status: app.status,
      isVerified: Boolean(user.isVerified),
      kycStatus,
      application: formatSafeKycApplication(app),
    });
  } catch (err) {
    console.error("Get Farmer KYC Error:", {
      farmerId: req.user._id.toString(),
      ...buildSafeKycErrorLog(err, "Failed to retrieve KYC status."),
    });
    return res.status(500).json({ message: "Failed to retrieve KYC status." });
  }
};

// @desc    Generate short-lived private signed download URL for farmer's own KYC document
// @route   GET /api/farmer/kyc/documents/:docId/access
// @access  Private (Farmer only)
export const getMyKycDocumentAccess = async (req, res) => {
  try {
    const { docId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(docId)) {
      return res.status(400).json({ message: "Invalid document identifier." });
    }

    // Strict ownership enforcement: query only the authenticated farmer's application
    const app = await KycApplication.findOne({ farmer: req.user._id }).lean();
    if (!app || !Array.isArray(app.documents)) {
      return res.status(404).json({ message: "KYC document not found." });
    }

    const doc = app.documents.find((entry) => entry._id?.toString() === docId);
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
    console.error("Farmer KYC document access failed:", {
      farmerId: req.user._id.toString(),
      statusCode: normalizeSafeHttpStatus(err?.statusCode) ?? 500,
      ...buildSafeKycErrorLog(err, "Failed to generate KYC document access link."),
    });
    return res.status(err.statusCode === 503 ? 503 : 500).json({
      message:
        err.statusCode === 503
          ? "KYC document storage is not configured."
          : "Unable to generate document access link.",
    });
  }
};
