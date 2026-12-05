import dotenv from "dotenv";
import mongoose from "mongoose";
import { connectDB } from "../config/db.js";
import { auditAndReconcileLegacyCancelledOrders } from "../controllers/orderController.js";

dotenv.config();

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const restoreArg = args.find((a) => a.startsWith("--restore-ids="));
const approveRestoreOrderIds = restoreArg
  ? restoreArg
      .replace("--restore-ids=", "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  : [];

const run = async () => {
  await connectDB();
  try {
    const report = await auditAndReconcileLegacyCancelledOrders({
      dryRun: !apply,
      approveRestoreOrderIds,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((err) => {
  console.error("Legacy cancelled order reconciliation failed:", err.message);
  process.exit(1);
});
