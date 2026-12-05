import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
    },
    phone: {
      type: String,
      default: "",
    },
    role: {
      type: String,
      enum: ["consumer", "farmer", "admin"],
      default: "consumer",
    },
    // Governance Fields
    isActive: {
      type: Boolean,
      default: true,
    },
    deletionStatus: {
      type: String,
      enum: ["active", "deleting"],
      default: "active",
    },
    deletionRequestedAt: {
      type: Date,
      default: null,
    },
    preDeletionIsActive: {
      type: Boolean,
      default: null,
    },
    isVerified: {
      type: Boolean,
      default: false, // For Farmers
    },

    // Farmer Profile Fields
    farmName: {
      type: String,
      trim: true,
      default: "",
    },
    location: {
      type: String,
      trim: true,
      default: "",
    },
    farmAddress: {
      street: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      state: { type: String, trim: true, default: "" },
      pincode: { type: String, trim: true, default: "" },
    },
    farmSizeAcres: {
      type: Number,
      min: 0,
      default: null,
    },
    primaryCrops: {
      type: [String],
      default: [],
      validate: {
        validator: (arr) =>
          Array.isArray(arr) &&
          arr.length <= 15 &&
          arr.every((v) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 50),
        message: "primaryCrops must contain at most 15 valid crop names (1-50 chars each).",
      },
    },
    bio: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    kycStatus: {
      type: String,
      enum: ["not_submitted", "pending_review", "verified", "rejected"],
      default: function () {
        return this.isVerified ? "verified" : "not_submitted";
      },
    },

    // Verification Documents
    documents: [
      {
        docType: { type: String, default: "Aadhar" },
        url: { type: String, default: "" },
        status: {
          type: String,
          enum: ["pending", "valid", "rejected"],
          default: "pending",
        },
        idNumber: { type: String, default: "" },
        submittedAt: { type: Date, default: Date.now },
      },
    ],

    riskScore: {
      type: String,
      enum: ["Low", "Medium", "High"],
      default: "Low",
    },
  },
  { timestamps: true }
);

// PERF-01: Compound index for admin governance queries and role filtering
userSchema.index({ role: 1, isVerified: 1, isActive: 1 });

/**
 * Resolves a consistent KYC status from governance (`isVerified`) and `kycStatus`,
 * preventing contradictory pairs on legacy users or intermediate verification flows.
 */
export const resolveKycStatus = (user) => {
  if (!user) return "not_submitted";
  if (user.isVerified) return "verified";
  if (user.kycStatus === "pending_review" || user.kycStatus === "rejected") {
    return user.kycStatus;
  }
  return "not_submitted";
};

export default mongoose.model("User", userSchema);
