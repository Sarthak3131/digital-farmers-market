import mongoose from "mongoose";

const cleanupDocumentEntrySchema = new mongoose.Schema(
  {
    docId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    docType: {
      type: String,
      trim: true,
      default: "",
    },
    storageKey: {
      type: String,
      trim: true,
      default: "",
    },
    storageDeleted: {
      type: Boolean,
      default: false,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 300,
      default: "",
    },
  },
  { _id: false }
);

/**
 * Persistent recovery ledger for S3 KYC object deletions triggered during farmer account
 * deletion or post-commit cleanup so transient storage outages cannot leave silent orphans.
 */
const kycCleanupTaskSchema = new mongoose.Schema(
  {
    farmerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    initiatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    scope: {
      type: String,
      enum: ["farmer_deletion", "orphaned_upload"],
      default: "farmer_deletion",
      index: true,
    },
    farmerPreDeletionIsActive: {
      type: Boolean,
      default: null,
    },
    applicationSnapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    status: {
      type: String,
      enum: ["staged", "pending", "deferred", "in_progress", "completed", "failed"],
      default: "pending",
      index: true,
    },
    claimToken: {
      type: String,
      default: null,
      index: true,
    },
    claimExpiresAt: {
      type: Date,
      default: null,
    },
    nextRetryAt: {
      type: Date,
      default: null,
    },
    documents: {
      type: [cleanupDocumentEntrySchema],
      default: [],
    },
    attemptCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 300,
      default: "",
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

kycCleanupTaskSchema.index({ status: 1, nextRetryAt: 1, claimExpiresAt: 1, updatedAt: 1 });
kycCleanupTaskSchema.index(
  { farmerId: 1 },
  {
    name: "kyc_cleanup_active_farmer_unique",
    unique: true,
    partialFilterExpression: {
      scope: "farmer_deletion",
      status: { $in: ["staged", "pending", "in_progress", "failed"] },
    },
  }
);

export default mongoose.model("KycCleanupTask", kycCleanupTaskSchema);
