import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import roleMiddleware from "../middleware/roleMiddleware.js";
import { handleSingleKycUpload } from "../middleware/kycUpload.js";
import { kycSubmitRateLimiter, kycDocAccessRateLimiter } from "../middleware/rateLimiter.js";
import {
  getMyFarmerProfile,
  updateMyFarmerProfile,
} from "../controllers/farmerProfileController.js";
import {
  submitMyKycDocument,
  getMyKycApplication,
  getMyKycDocumentAccess,
} from "../controllers/kycController.js";

const router = express.Router();

// Strictly authenticated Farmer-only routes; identity derived solely from req.user
router.use(protect, roleMiddleware("farmer"));

router
  .route("/profile")
  .get(getMyFarmerProfile)
  .put(updateMyFarmerProfile);

router
  .route("/kyc")
  .get(getMyKycApplication)
  .post(kycSubmitRateLimiter, handleSingleKycUpload, submitMyKycDocument);

router.get("/kyc/documents/:docId/access", kycDocAccessRateLimiter, getMyKycDocumentAccess);

export default router;
