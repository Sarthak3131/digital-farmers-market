export const MAX_BIO_LENGTH = 500;
export const MAX_PRIMARY_CROPS = 15;
export const MAX_CROP_LENGTH = 50;
export const MAX_FARM_SIZE_ACRES = 100000;

/**
 * Normalizes a server farmer profile into controlled UI form state.
 * Preserves `0` for farmSizeAcres while representing `null`/`undefined` as "".
 */
export const createInitialProfileForm = (profile = {}) => ({
  name: typeof profile?.name === "string" ? profile.name : "",
  phone: typeof profile?.phone === "string" ? profile.phone : "",
  farmName: typeof profile?.farmName === "string" ? profile.farmName : "",
  location: typeof profile?.location === "string" ? profile.location : "",
  farmAddress: {
    street:
      typeof profile?.farmAddress?.street === "string" ? profile.farmAddress.street : "",
    city: typeof profile?.farmAddress?.city === "string" ? profile.farmAddress.city : "",
    state: typeof profile?.farmAddress?.state === "string" ? profile.farmAddress.state : "",
    pincode:
      typeof profile?.farmAddress?.pincode === "string" ? profile.farmAddress.pincode : "",
  },
  farmSizeAcres:
    profile?.farmSizeAcres === null || profile?.farmSizeAcres === undefined
      ? ""
      : String(profile.farmSizeAcres),
  primaryCrops: Array.isArray(profile?.primaryCrops) ? [...profile.primaryCrops] : [],
  bio: typeof profile?.bio === "string" ? profile.bio : "",
});

/**
 * Validates profile form fields matching backend `farmerProfileController.js` rules.
 */
export const validateFarmerProfileForm = (form = {}) => {
  const errors = {};

  const name = typeof form.name === "string" ? form.name.trim() : "";
  if (!name) {
    errors.name = "Full name is required.";
  } else if (name.length < 2 || name.length > 100) {
    errors.name = "Full name must be between 2 and 100 characters.";
  }

  const phone = typeof form.phone === "string" ? form.phone.trim() : "";
  if (phone !== "") {
    const digits = phone.replace(/\D/g, "");
    if (!/^\+?[\d\s\-()]{7,20}$/.test(phone) || digits.length < 10 || digits.length > 15) {
      errors.phone = "Enter a valid phone number (10 to 15 digits, e.g. +91 98765 43210).";
    }
  }

  const farmName = typeof form.farmName === "string" ? form.farmName.trim() : "";
  if (farmName.length > 120) {
    errors.farmName = "Farm name must not exceed 120 characters.";
  }

  const location = typeof form.location === "string" ? form.location.trim() : "";
  if (location.length > 150) {
    errors.location = "Location must not exceed 150 characters.";
  }

  const addr = form.farmAddress || {};
  const street = typeof addr.street === "string" ? addr.street.trim() : "";
  const city = typeof addr.city === "string" ? addr.city.trim() : "";
  const state = typeof addr.state === "string" ? addr.state.trim() : "";
  const pincode = typeof addr.pincode === "string" ? addr.pincode.trim() : "";

  if (street.length > 150) {
    errors["farmAddress.street"] = "Street address must not exceed 150 characters.";
  }
  if (city.length > 80) {
    errors["farmAddress.city"] = "City must not exceed 80 characters.";
  }
  if (state.length > 80) {
    errors["farmAddress.state"] = "State must not exceed 80 characters.";
  }
  if (pincode !== "" && !/^\d{6}$/.test(pincode)) {
    errors["farmAddress.pincode"] = "Pincode must be a valid 6-digit Indian postal code.";
  }

  const rawSize =
    form.farmSizeAcres === null || form.farmSizeAcres === undefined
      ? ""
      : String(form.farmSizeAcres).trim();
  if (rawSize !== "") {
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawSize)) {
      errors.farmSizeAcres = "Farm size must be a valid non-negative number (e.g. 0 or 12.5).";
    } else {
      const num = Number(rawSize);
      if (!Number.isFinite(num) || num < 0 || num > MAX_FARM_SIZE_ACRES) {
        errors.farmSizeAcres = `Farm size must be between 0 and ${MAX_FARM_SIZE_ACRES.toLocaleString("en-IN")} acres.`;
      }
    }
  }

  if (form.primaryCrops !== undefined && !Array.isArray(form.primaryCrops)) {
    errors.primaryCrops = "Primary crops must be a list of crop names.";
  } else if (Array.isArray(form.primaryCrops) && form.primaryCrops.length > MAX_PRIMARY_CROPS) {
    errors.primaryCrops = `You can list at most ${MAX_PRIMARY_CROPS} primary crops.`;
  } else if (Array.isArray(form.primaryCrops)) {
    const invalidCrop = form.primaryCrops.find(
      (c) => typeof c !== "string" || c.trim().length === 0 || c.trim().length > MAX_CROP_LENGTH
    );
    if (invalidCrop !== undefined) {
      errors.primaryCrops = `Each crop name must be 1 to ${MAX_CROP_LENGTH} characters.`;
    }
  }

  const bio = typeof form.bio === "string" ? form.bio.trim() : "";
  if (bio.length > MAX_BIO_LENGTH) {
    errors.bio = `Bio must not exceed ${MAX_BIO_LENGTH} characters.`;
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
};

/**
 * Validates and appends crop name(s) from a text input into primaryCrops.
 * Supports comma-separated entries and case-insensitive deduplication.
 */
export const addCropsFromInput = (existingCrops = [], rawInput = "") => {
  const current = Array.isArray(existingCrops) ? [...existingCrops] : [];
  const seenLower = new Set(current.map((c) => c.trim().toLowerCase()));

  const parts = String(rawInput)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return { nextCrops: current, error: null, addedCount: 0 };
  }

  let addedCount = 0;
  for (const part of parts) {
    if (part.length > MAX_CROP_LENGTH) {
      return {
        nextCrops: current,
        error: `Crop name "${part.slice(0, 20)}..." must not exceed ${MAX_CROP_LENGTH} characters.`,
        addedCount,
      };
    }
    const key = part.toLowerCase();
    if (seenLower.has(key)) {
      continue;
    }
    if (current.length >= MAX_PRIMARY_CROPS) {
      return {
        nextCrops: current,
        error: `Maximum of ${MAX_PRIMARY_CROPS} primary crops allowed.`,
        addedCount,
      };
    }
    seenLower.add(key);
    current.push(part);
    addedCount += 1;
  }

  return { nextCrops: current, error: null, addedCount };
};

/**
 * Constructs a strictly allowlisted PUT /api/farmer/profile request payload.
 * Governance, ownership, and sensitive fields are explicitly excluded.
 */
export const buildProfileUpdatePayload = (form = {}) => {
  const rawSize =
    form.farmSizeAcres === null || form.farmSizeAcres === undefined
      ? ""
      : String(form.farmSizeAcres).trim();

  let farmSizeAcres = null;
  if (rawSize !== "") {
    farmSizeAcres = Number(rawSize);
  }

  const normalizedCrops = [];
  const seenLower = new Set();
  if (Array.isArray(form.primaryCrops)) {
    for (const entry of form.primaryCrops) {
      if (typeof entry !== "string") continue;
      const clean = entry.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seenLower.has(key)) {
        seenLower.add(key);
        normalizedCrops.push(clean);
      }
    }
  }

  const addr = form.farmAddress || {};

  return {
    name: typeof form.name === "string" ? form.name.trim() : "",
    phone: typeof form.phone === "string" ? form.phone.trim() : "",
    farmName: typeof form.farmName === "string" ? form.farmName.trim() : "",
    location: typeof form.location === "string" ? form.location.trim() : "",
    farmAddress: {
      street: typeof addr.street === "string" ? addr.street.trim() : "",
      city: typeof addr.city === "string" ? addr.city.trim() : "",
      state: typeof addr.state === "string" ? addr.state.trim() : "",
      pincode: typeof addr.pincode === "string" ? addr.pincode.trim() : "",
    },
    farmSizeAcres,
    primaryCrops: normalizedCrops,
    bio: typeof form.bio === "string" ? form.bio.trim() : "",
  };
};

/**
 * Deep comparison of two profile forms so unsaved-edit state updates cleanly.
 */
export const areProfileFormsEqual = (a, b) => {
  if (!a || !b) return false;
  if (
    a.name !== b.name ||
    a.phone !== b.phone ||
    a.farmName !== b.farmName ||
    a.location !== b.location ||
    a.farmSizeAcres !== b.farmSizeAcres ||
    a.bio !== b.bio
  ) {
    return false;
  }

  const addrA = a.farmAddress || {};
  const addrB = b.farmAddress || {};
  if (
    addrA.street !== addrB.street ||
    addrA.city !== addrB.city ||
    addrA.state !== addrB.state ||
    addrA.pincode !== addrB.pincode
  ) {
    return false;
  }

  const cropsA = Array.isArray(a.primaryCrops) ? a.primaryCrops : [];
  const cropsB = Array.isArray(b.primaryCrops) ? b.primaryCrops : [];
  if (cropsA.length !== cropsB.length) return false;
  return cropsA.every((crop, idx) => crop === cropsB[idx]);
};

/**
 * Resolves verification state consistently with backend `resolveKycStatus(user)`.
 */
export const resolveFarmerVerificationState = (profile) => {
  if (!profile) return "not_submitted";
  if (profile.isVerified) return "verified";
  if (profile.kycStatus === "pending_review" || profile.kycStatus === "rejected") {
    return profile.kycStatus;
  }
  return "not_submitted";
};

export const VERIFICATION_STATUS_META = {
  not_submitted: {
    status: "not_submitted",
    label: "Not Submitted",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    headline: "KYC Verification Not Submitted",
    summary:
      "Your farm account is active in the Farmer Portal, but identity or land verification documents have not been submitted yet.",
    guidance:
      "Submit your verification details and one supporting document (JPEG, PNG, or PDF up to 5 MB) from the Verification page to earn your Verified Producer badge.",
  },
  pending_review: {
    status: "pending_review",
    label: "Pending Review",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    headline: "Verification Pending Review",
    summary:
      "Your KYC application has been submitted and is currently awaiting administrator review.",
    guidance:
      "No further action is required right now. Once an administrator completes the review, your verification status will update automatically.",
  },
  verified: {
    status: "verified",
    label: "Verified Producer",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    headline: "Verified TerraFresh Producer",
    summary:
      "Your producer account is verified on TerraFresh. Buyers see a verified producer badge alongside your produce listings and auctions.",
    guidance:
      "Keep your farm contact details and produce inventory current so orders and buyer communication stay reliable.",
  },
  rejected: {
    status: "rejected",
    label: "Verification Rejected",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
    headline: "Verification Not Approved",
    summary:
      "Your latest verification review did not result in approval.",
    guidance:
      "Review the rejection feedback and upload a clearer replacement document below for administrator review.",
  },
};

export const getVerificationDisplayMeta = (profileOrStatus) => {
  const key =
    typeof profileOrStatus === "string" && VERIFICATION_STATUS_META[profileOrStatus]
      ? profileOrStatus
      : resolveFarmerVerificationState(profileOrStatus);
  return VERIFICATION_STATUS_META[key] || VERIFICATION_STATUS_META.not_submitted;
};
