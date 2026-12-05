import bcrypt from "bcryptjs";
import User, { resolveKycStatus } from "../models/User.js";
import generateToken from "../utils/generateToken.js";
import { createNotification } from "./adminController.js";

const formatAuthUserPayload = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  isVerified: Boolean(user.isVerified),
  isActive: Boolean(user.isActive),
  kycStatus: resolveKycStatus(user),
});

export const register = async (req, res) => {
  try {
    const { name, email, password, role } = req.body;

    // SEC-07: Validate input types and presence
    if (
      !name || typeof name !== "string" || !name.trim() ||
      !email || typeof email !== "string" || !email.trim() ||
      !password || typeof password !== "string"
    ) {
      return res.status(400).json({ message: "Valid name, email, and password strings are required" });
    }

    // Security: Prevent privilege escalation to admin via registration
    const normalizedRole = role ? role.toLowerCase().trim() : "consumer";
    if (normalizedRole === "admin" || !["consumer", "farmer"].includes(normalizedRole)) {
      return res.status(400).json({
        message: "Invalid role specified. Self-registration is restricted to consumer or farmer roles only."
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const userExists = await User.findOne({ email: cleanEmail });
    if (userExists) {
      return res.status(400).json({ message: "User already exists with this email" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const user = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashed,
      role: normalizedRole,
      isVerified: normalizedRole === "farmer" ? false : true,
      isActive: true
    });

    if (user) {
      // Notify Admin if Farmer Registers
      if (normalizedRole === 'farmer') {
        const notif = await createNotification(
          "New Farmer Registration",
          `Farmer ${user.name} has registered and awaits verification.`,
          "warning",
          "/admin/farmer-verification"
        );

        // Security Hardening: Scope admin notification strictly to authenticated admin room
        const io = req.app.get("io");
        if (io && notif) {
          io.to("admin_room").emit("admin_notification", notif);
        }
      }

      res.status(201).json({
        token: generateToken(user._id, user.role),
        user: formatAuthUserPayload(user)
      });
    } else {
      res.status(400).json({ message: "Invalid user data" });
    }
  } catch (error) {
    console.error("Registration error:", error);
    res.status(500).json({ message: error.message || "Server error" });
  }
};

export const login = async (req, res) => {
  try {
    const { email, password } = req.body;
    const rawExpectedRole = req.body.expectedRole || req.body.role;
    const expectedRole = typeof rawExpectedRole === "string" ? rawExpectedRole.toLowerCase().trim() : "";

    // SEC-07: Validate input types and presence
    if (!email || typeof email !== "string" || !email.trim() || !password || typeof password !== "string") {
      return res.status(400).json({ message: "Valid email and password strings are required" });
    }

    if (expectedRole && !["consumer", "farmer", "admin"].includes(expectedRole)) {
      return res.status(400).json({ message: "Invalid portal role specified" });
    }

    const cleanEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: cleanEmail });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    if (!user.isActive) {
      return res.status(403).json({ message: "Your account has been deactivated. Please contact support." });
    }

    // Role Enforcement: Compare expected portal against authenticated user's actual database role
    if (expectedRole && user.role !== expectedRole) {
      return res.status(403).json({
        message: `Access denied: This account is not authorized for the ${expectedRole} portal.`
      });
    }

    res.json({
      token: generateToken(user._id, user.role),
      user: formatAuthUserPayload(user)
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ message: error.message || "Server error" });
  }
};

// @desc    Get current user profile / verify session
// @route   GET /api/auth/me
// @access  Private
export const getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .select("-password -documents -riskScore")
      .lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.json({
      ...user,
      kycStatus: resolveKycStatus(user),
    });
  } catch (error) {
    console.error("GetMe error:", error);
    res.status(500).json({ message: error.message || "Server error" });
  }
};
