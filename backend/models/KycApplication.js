import mongoose from "mongoose";

// Strict allowlist for opaque object-storage keys (forbids URLs, drive letters, colons, backslashes, traversal, query/hash)
const SAFE_STORAGE_KEY_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*[a-zA-Z0-9]$/;

export const isValidStorageKey = (v) =>
  typeof v === "string" &&
  v.length >= 8 &&
  v.length <= 200 &&
  SAFE_STORAGE_KEY_REGEX.test(v) &&
  !v.includes("..") &&
  !v.includes("//");

// Optional masked PAN format: prohibits unmasked PANs or any raw PAN digits; middle 4 digit positions must be masked with '*'
export const isValidMaskedPan = (v) => {
  if (v === undefined || v === null || v === "") return true;
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (trimmed === "") return true;
  return (
    /^[A-Z*]{10}$/.test(trimmed) &&
    trimmed.slice(5, 9) === "****" &&
    (trimmed.match(/\*/g) || []).length >= 4
  );
};

const kycDocumentMetadataSchema = new mongoose.Schema(
  {
    docType: {
      type: String,
      enum: ["identity_proof", "land_record", "pan_card", "kcc"],
      required: true,
    },
    storageKey: {
      type: String,
      required: function () {
        return !this.storageDeleted;
      },
      trim: true,
      default: "",
      validate: {
        validator: function (v) {
          if (this.storageDeleted && (v === "" || v === undefined || v === null)) {
            return true;
          }
          return isValidStorageKey(v);
        },
        message: "storageKey must be a safe opaque object-storage key without schemes, drive paths, colons, backslashes, or traversal.",
      },
    },
    originalName: {
      type: String,
      trim: true,
      maxlength: 255,
      default: "",
    },
    mimeType: {
      type: String,
      enum: ["image/jpeg", "image/png", "application/pdf"],
      required: true,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
      max: 5 * 1024 * 1024,
    },
    status: {
      type: String,
      enum: ["pending", "valid", "rejected"],
      default: "pending",
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    supersededAt: {
      type: Date,
      default: null,
    },
    storageDeleted: {
      type: Boolean,
      default: false,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const decisionHistoryEntrySchema = new mongoose.Schema(
  {
    decision: {
      type: String,
      enum: ["pending_review", "verified", "rejected"],
      required: true,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

/**
 * KYC Application model separated from core User profile for privacy, auditability,
 * and private document metadata isolation. Enforces at most one active application per farmer.
 */
const kycApplicationSchema = new mongoose.Schema(
  {
    farmer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    status: {
      type: String,
      enum: ["pending_review", "verified", "rejected"],
      default: "pending_review",
    },
    applicantDetails: {
      fullName: { type: String, required: true, trim: true, maxlength: 120 },
      phone: { type: String, required: true, trim: true, maxlength: 20 },
      dob: { type: Date, default: null },
      panMasked: {
        type: String,
        trim: true,
        maxlength: 20,
        default: "",
        validate: {
          validator: isValidMaskedPan,
          message: "panMasked must be properly masked (e.g. ABCDE****F) and must not contain raw PAN digits.",
        },
      },
      farmName: { type: String, trim: true, maxlength: 120, default: "" },
      farmSizeAcres: { type: Number, min: 0, default: null },
      primaryCrop: { type: String, trim: true, maxlength: 80, default: "" },
      farmAddress: {
        street: { type: String, trim: true, maxlength: 150, default: "" },
        city: { type: String, trim: true, maxlength: 80, default: "" },
        state: { type: String, trim: true, maxlength: 80, default: "" },
        pincode: { type: String, trim: true, maxlength: 12, default: "" },
      },
    },
    documents: {
      type: [kycDocumentMetadataSchema],
      default: [],
    },
    submittedAt: {
      type: Date,
      default: Date.now,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    decisionHistory: {
      type: [decisionHistoryEntrySchema],
      default: [],
    },
  },
  { timestamps: true }
);

kycApplicationSchema.index({ status: 1, submittedAt: -1 });
kycApplicationSchema.index({ reviewedBy: 1, reviewedAt: -1 });

export default mongoose.model("KycApplication", kycApplicationSchema);
