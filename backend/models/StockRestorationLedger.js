import mongoose from "mongoose";

/**
 * Durable idempotency ledger written strictly inside the same MongoDB
 * replica-set transaction as Product stock increments and Order state changes.
 * Prevents both premature key eviction ($slice hazard) and unbounded growth on Product documents.
 */
const stockRestorationLedgerSchema = new mongoose.Schema(
  {
    restorationKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },
    itemId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
    status: {
      type: String,
      enum: ["applied", "product_missing"],
      default: "applied",
    },
  },
  { timestamps: true }
);

export default mongoose.model("StockRestorationLedger", stockRestorationLedgerSchema);
