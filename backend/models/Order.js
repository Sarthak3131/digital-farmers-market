import mongoose from "mongoose";

const orderSchema = new mongoose.Schema(
  {
    buyer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    items: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
        auction: { type: mongoose.Schema.Types.ObjectId, ref: "Auction" },
        seller: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        name: { type: String, required: true },
        quantity: { type: Number, required: true, default: 1 },
        price: { type: Number, required: true },
        image: { type: String },
        unit: { type: String, default: "kg" },
        fulfillmentStatus: {
          type: String,
          enum: ["pending", "processing", "shipped", "delivered", "cancelled"],
          default: function () {
            // Backward compatibility: if hydrating or creating an item on a legacy order
            // without explicit item-level fulfillmentStatus, fall back safely to parent order.status.
            const parent = typeof this.parent === "function" ? this.parent() : null;
            if (parent && parent.status) {
              if (parent.status === "completed") return "delivered";
              if (["pending", "processing", "shipped", "delivered", "cancelled"].includes(parent.status)) {
                return parent.status;
              }
            }
            return "pending";
          },
        },
        stockRestorationState: {
          type: String,
          enum: ["none", "pending", "restored", "product_missing", "legacy_reconciled"],
          default: "none",
        },
      },
    ],
    subtotal: {
      type: Number,
      default: 0,
    },
    tax: {
      type: Number,
      default: 0,
    },
    deliveryFee: {
      type: Number,
      default: 0,
    },
    platformFee: {
      type: Number,
      default: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
    },
    shippingAddress: {
      name: { type: String, default: "" },
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
      address: { type: String, default: "" },
      city: { type: String, default: "" },
      state: { type: String, default: "" },
      pincode: { type: String, default: "" },
      instructions: { type: String, default: "" },
    },
    status: {
      type: String,
      enum: ["pending", "processing", "shipped", "delivered", "completed", "cancelled"],
      default: "pending",
    },
    paymentMethod: {
      type: String,
      default: "COD",
    },
    paymentStatus: {
      type: String,
      enum: ["pending", "completed", "failed", "refunded"],
      default: "pending",
    },
    paymentGateway: {
      type: String,
      default: null,
    },
    isSimulatedPayment: {
      type: Boolean,
      default: null,
    },
    trackingId: {
      type: String,
    },
    stockRestorationStatus: {
      type: String,
      enum: [
        "not_needed",
        "pending",
        "in_progress",
        "completed",
        "completed_with_missing_products",
        "failed",
        "legacy_reconciled",
      ],
      default: "not_needed",
    },
    stockRestorationError: {
      type: String,
      default: "",
    },
    stockRestorationClaimToken: {
      type: String,
      default: null,
    },
    stockRestorationClaimExpiresAt: {
      type: Date,
      default: null,
    },
    stockRestorationAttempts: {
      type: Number,
      default: 0,
    },
    stockRestorationNextRetryAt: {
      type: Date,
      default: null,
    },
    stockRestorationLastCompletedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// PERF-01: Performance indexes for consumer orders, farmer fulfillment and tracking lookup
orderSchema.index({ buyer: 1, createdAt: -1 });
orderSchema.index({ "items.seller": 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ trackingId: 1 }, { unique: true, sparse: true });
orderSchema.index({ status: 1, stockRestorationStatus: 1, stockRestorationNextRetryAt: 1, createdAt: 1 });
orderSchema.index({ "items.product": 1, status: 1, stockRestorationStatus: 1 });

export default mongoose.model("Order", orderSchema);
