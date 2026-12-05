import express from "express";
import {
    getAllUsers,
    getPendingFarmers,
    toggleUserStatus,
    deleteUser,
    verifyFarmer,
    rejectFarmer,
    stopAuction,
    getDashboardStats,
    getSystemConfig,
    updateSystemConfig,
    getRevenueAnalytics,
    getDisputes,
    resolveDispute,
    getNotifications,
    markNotificationRead
} from "../controllers/adminController.js";
import {
    getAdminKycQueue,
    getAdminKycApplicationById,
    getAdminKycDocumentAccess,
    approveAdminKycApplication,
    rejectAdminKycApplication,
    retryPendingKycCleanupTasks
} from "../controllers/adminKycController.js";
import { protect, admin } from "../middleware/authMiddleware.js";
import { kycDocAccessRateLimiter } from "../middleware/rateLimiter.js";

const router = express.Router();

router.use(protect); // All admin routes active protection
router.use(admin); // All admin routes require admin role

// Config
router.get("/config", getSystemConfig);
router.put("/config", updateSystemConfig);

// Stats & Financials
router.get("/stats", getDashboardStats);
router.get("/revenue", getRevenueAnalytics);

// Disputes
router.get("/disputes", getDisputes);
router.put("/disputes/:id/resolve", resolveDispute);

// Notifications
router.get("/notifications", getNotifications);
router.put("/notifications/:id/read", markNotificationRead);

// User Management
router.get("/users", getAllUsers);
router.put("/users/:id/status", toggleUserStatus);
router.delete("/users/:id", deleteUser);

// Farmer Verification (Legacy User endpoints)
router.get("/farmers/pending", getPendingFarmers);
router.put("/farmers/:id/verify", verifyFarmer);
router.put("/farmers/:id/reject", rejectFarmer);

// Farmer KYC Review Queue (Step 4D-E3-C)
router.get("/kyc", getAdminKycQueue);
router.post("/kyc/cleanup/retry", retryPendingKycCleanupTasks);
router.get("/kyc/:applicationId", getAdminKycApplicationById);
router.get("/kyc/:applicationId/documents/:docId/access", kycDocAccessRateLimiter, getAdminKycDocumentAccess);
router.put("/kyc/:applicationId/approve", approveAdminKycApplication);
router.put("/kyc/:applicationId/reject", rejectAdminKycApplication);

// Auction Control
router.put("/auctions/:id/stop", stopAuction);

export default router;