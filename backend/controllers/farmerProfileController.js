import User, { resolveKycStatus } from "../models/User.js";

const FORBIDDEN_PROFILE_FIELDS = [
  "_id",
  "id",
  "userId",
  "farmerId",
  "role",
  "isVerified",
  "isActive",
  "riskScore",
  "kycStatus",
  "documents",
  "password",
  "email",
];

const ALLOWLISTED_PROFILE_FIELDS = new Set([
  "name",
  "phone",
  "farmName",
  "location",
  "farmAddress",
  "farmSizeAcres",
  "primaryCrops",
  "bio",
]);

/**
 * Projects a User record into an explicit public-safe farmer profile view
 * without password, private KYC documents, or governance risk metadata.
 */
export const formatSafeFarmerProfile = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone || "",
  role: user.role,
  isActive: Boolean(user.isActive),
  isVerified: Boolean(user.isVerified),
  kycStatus: resolveKycStatus(user),
  farmName: user.farmName || "",
  location: user.location || "",
  farmAddress: {
    street: user.farmAddress?.street || "",
    city: user.farmAddress?.city || "",
    state: user.farmAddress?.state || "",
    pincode: user.farmAddress?.pincode || "",
  },
  farmSizeAcres: user.farmSizeAcres ?? null,
  primaryCrops: Array.isArray(user.primaryCrops) ? user.primaryCrops : [],
  bio: user.bio || "",
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const validateAndSanitizePhone = (val) => {
  if (typeof val !== "string") return { error: "Phone must be a string." };
  const trimmed = val.trim();
  if (trimmed === "") return { value: "" };
  const digits = trimmed.replace(/\D/g, "");
  if (!/^\+?[\d\s\-()]{7,20}$/.test(trimmed) || digits.length < 10 || digits.length > 15) {
    return { error: "Invalid phone number. Expected 10 to 15 digits." };
  }
  return { value: trimmed };
};

/**
 * Validates optional farm size in acres.
 * Clearing rule: `null`, `""`, and whitespace-only strings (`"   "`) clear `farmSizeAcres` to `null`
 * rather than coercing whitespace to `0`. Numeric `0`..`100000` (or clean decimal strings) are accepted.
 */
const validateAndSanitizeFarmSize = (val) => {
  if (val === null) return { value: null };
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return { value: null };
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
      return { error: "farmSizeAcres must be a valid non-negative number between 0 and 100000." };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
      return { error: "farmSizeAcres must be a valid number between 0 and 100000." };
    }
    return { value: parsed };
  }
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > 100000) {
    return { error: "farmSizeAcres must be a valid number between 0 and 100000." };
  }
  return { value: val };
};

const validateAndSanitizeFarmAddress = (addr, existingAddress = {}) => {
  if (!addr || typeof addr !== "object" || Array.isArray(addr)) {
    return { error: "farmAddress must be a plain object." };
  }
  const allowedKeys = new Set(["street", "city", "state", "pincode"]);
  const unknownKeys = Object.keys(addr).filter((k) => !allowedKeys.has(k));
  if (unknownKeys.length > 0) {
    return { error: `Unsupported farmAddress field(s): ${unknownKeys.join(", ")}.` };
  }

  const next = {
    street: existingAddress?.street || "",
    city: existingAddress?.city || "",
    state: existingAddress?.state || "",
    pincode: existingAddress?.pincode || "",
  };

  for (const [k, maxLen] of [
    ["street", 150],
    ["city", 80],
    ["state", 80],
  ]) {
    if (addr[k] !== undefined) {
      if (typeof addr[k] !== "string") {
        return { error: `farmAddress.${k} must be a string.` };
      }
      const trimmed = addr[k].trim();
      if (trimmed.length > maxLen) {
        return { error: `farmAddress.${k} must not exceed ${maxLen} characters.` };
      }
      next[k] = trimmed;
    }
  }

  if (addr.pincode !== undefined) {
    if (typeof addr.pincode !== "string") {
      return { error: "farmAddress.pincode must be a string." };
    }
    const pin = addr.pincode.trim();
    if (pin !== "" && !/^\d{6}$/.test(pin)) {
      return { error: "farmAddress.pincode must be a valid 6-digit postal code." };
    }
    next.pincode = pin;
  }

  return { value: next };
};

// @desc    Get authenticated farmer's own profile
// @route   GET /api/farmer/profile
// @access  Private (Farmer only)
export const getMyFarmerProfile = async (req, res) => {
  try {
    const farmer = await User.findById(req.user._id)
      .select("-password -documents -riskScore")
      .lean();

    if (!farmer) {
      return res.status(404).json({ message: "Farmer profile not found." });
    }

    res.json(formatSafeFarmerProfile(farmer));
  } catch (error) {
    console.error("Get Farmer Profile Error:", error);
    res.status(500).json({ message: "Failed to retrieve farmer profile." });
  }
};

// @desc    Update authenticated farmer's own allowlisted profile fields
// @route   PUT /api/farmer/profile
// @access  Private (Farmer only)
export const updateMyFarmerProfile = async (req, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ message: "Request body must be a JSON object." });
    }

    const receivedKeys = Object.keys(body);
    const forbiddenFound = receivedKeys.filter((k) => FORBIDDEN_PROFILE_FIELDS.includes(k));
    if (forbiddenFound.length > 0) {
      return res.status(400).json({
        message: `Modification of restricted field(s) is not permitted: ${forbiddenFound.join(", ")}.`,
      });
    }

    const unsupportedKeys = receivedKeys.filter((k) => !ALLOWLISTED_PROFILE_FIELDS.has(k));
    if (unsupportedKeys.length > 0) {
      return res.status(400).json({
        message: `Unsupported profile field(s): ${unsupportedKeys.join(", ")}.`,
      });
    }

    const currentFarmer = await User.findById(req.user._id)
      .select("-password -documents -riskScore")
      .lean();
    if (!currentFarmer) {
      return res.status(404).json({ message: "Farmer profile not found." });
    }

    const updates = {};

    if (body.name !== undefined) {
      if (typeof body.name !== "string") {
        return res.status(400).json({ message: "name must be a string." });
      }
      const trimmed = body.name.trim();
      if (trimmed.length < 2 || trimmed.length > 100) {
        return res.status(400).json({ message: "name must be between 2 and 100 characters." });
      }
      updates.name = trimmed;
    }

    if (body.phone !== undefined) {
      const phoneRes = validateAndSanitizePhone(body.phone);
      if (phoneRes.error) {
        return res.status(400).json({ message: phoneRes.error });
      }
      updates.phone = phoneRes.value;
    }

    if (body.farmName !== undefined) {
      if (typeof body.farmName !== "string") {
        return res.status(400).json({ message: "farmName must be a string." });
      }
      const trimmed = body.farmName.trim();
      if (trimmed.length > 120) {
        return res.status(400).json({ message: "farmName must not exceed 120 characters." });
      }
      updates.farmName = trimmed;
    }

    if (body.location !== undefined) {
      if (typeof body.location !== "string") {
        return res.status(400).json({ message: "location must be a string." });
      }
      const trimmed = body.location.trim();
      if (trimmed.length > 150) {
        return res.status(400).json({ message: "location must not exceed 150 characters." });
      }
      updates.location = trimmed;
    }

    if (body.farmAddress !== undefined) {
      const addrRes = validateAndSanitizeFarmAddress(body.farmAddress, currentFarmer.farmAddress);
      if (addrRes.error) {
        return res.status(400).json({ message: addrRes.error });
      }
      updates.farmAddress = addrRes.value;
    }

    if (body.farmSizeAcres !== undefined) {
      const sizeRes = validateAndSanitizeFarmSize(body.farmSizeAcres);
      if (sizeRes.error) {
        return res.status(400).json({ message: sizeRes.error });
      }
      updates.farmSizeAcres = sizeRes.value;
    }

    if (body.primaryCrops !== undefined) {
      if (!Array.isArray(body.primaryCrops)) {
        return res.status(400).json({ message: "primaryCrops must be an array of strings." });
      }
      if (body.primaryCrops.length > 15) {
        return res.status(400).json({ message: "primaryCrops cannot exceed 15 items." });
      }
      const normalized = [];
      const seenLower = new Set();
      for (const entry of body.primaryCrops) {
        if (typeof entry !== "string") {
          return res.status(400).json({ message: "Each entry in primaryCrops must be a string." });
        }
        const clean = entry.trim();
        if (clean.length === 0 || clean.length > 50) {
          return res.status(400).json({
            message: "Each crop name in primaryCrops must be 1 to 50 characters.",
          });
        }
        const key = clean.toLowerCase();
        if (!seenLower.has(key)) {
          seenLower.add(key);
          normalized.push(clean);
        }
      }
      updates.primaryCrops = normalized;
    }

    if (body.bio !== undefined) {
      if (typeof body.bio !== "string") {
        return res.status(400).json({ message: "bio must be a string." });
      }
      const trimmed = body.bio.trim();
      if (trimmed.length > 500) {
        return res.status(400).json({ message: "bio must not exceed 500 characters." });
      }
      updates.bio = trimmed;
    }

    if (Object.keys(updates).length === 0) {
      return res.json(formatSafeFarmerProfile(currentFarmer));
    }

    const updatedFarmer = await User.findOneAndUpdate(
      { _id: req.user._id, role: "farmer" },
      { $set: updates },
      { new: true, runValidators: true }
    )
      .select("-password -documents -riskScore")
      .lean();

    if (!updatedFarmer) {
      return res.status(404).json({ message: "Farmer profile not found." });
    }

    res.json(formatSafeFarmerProfile(updatedFarmer));
  } catch (error) {
    console.error("Update Farmer Profile Error:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    res.status(500).json({ message: "Failed to update farmer profile." });
  }
};
