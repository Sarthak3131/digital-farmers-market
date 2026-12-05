import express from "express";
import { protect, admin } from "../middleware/authMiddleware.js";
import roleMiddleware from "../middleware/roleMiddleware.js";
import { orderRateLimiter } from "../middleware/rateLimiter.js";
import {
  createOrder,
  getMyOrders,
  getFarmerOrders,
  getOrderById,
  updateOrderStatus,
  fulfillFarmerOrderItems,
  cancelMyOrder,
  adminRecoverOrderRestoration,
  getAllOrders,
  confirmPayment
} from "../controllers/orderController.js";

const router = express.Router();

// Order creation and admin listing
router.route("/")
  .post(protect, orderRateLimiter, createOrder)
  .get(protect, admin, getAllOrders);

// User-specific orders
router.route("/my").get(protect, getMyOrders);

// Farmer-specific orders (produce sold by this farmer)
router.route("/farmer").get(protect, roleMiddleware("farmer", "admin"), getFarmerOrders);

// Single order details
router.route("/:id").get(protect, getOrderById);

// Farmer item-level independent fulfillment (multi-seller safe)
router.route("/:id/fulfillment").put(protect, roleMiddleware("farmer"), fulfillFarmerOrderItems);

// Order status updates (Admin / single-seller order-level lifecycle per SEC-05)
router.route("/:id/status").put(protect, roleMiddleware("farmer", "admin"), updateOrderStatus);

// Order cancellation by customer
router.route("/:id/cancel").put(protect, cancelMyOrder);

// Admin recovery retry for incomplete cancellation stock restoration
router.route("/:id/recover-restoration").post(protect, admin, adminRecoverOrderRestoration);

// Confirm payment (SEC-02: Explicit sandbox gateway / verified webhook)
router.route("/:id/confirm-payment").post(protect, confirmPayment);

export default router;
