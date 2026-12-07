import crypto from "node:crypto";
import mongoose from "mongoose";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import StockRestorationLedger from "../models/StockRestorationLedger.js";

// Helper to round to 2 decimal places
const round2 = (num) => Math.round((num + Number.EPSILON) * 100) / 100;

// Helper to calculate verified order financial breakdown
export const calculateOrderFinancials = (subtotal) => {
  const numSubtotal = Math.max(0, Number(subtotal) || 0);
  const roundedSubtotal = round2(numSubtotal);
  const tax = round2(roundedSubtotal * 0.05);
  const platformFee = round2(roundedSubtotal * 0.025);
  const deliveryFee = roundedSubtotal >= 500 ? 0 : 40;
  const totalAmount = round2(roundedSubtotal + tax + deliveryFee);
  return { subtotal: roundedSubtotal, tax, platformFee, deliveryFee, totalAmount };
};

// Helper to compute correct inventory status based on stock volume conventions
export const computeStatusFromStock = (stock) => {
  if (stock <= 0) return "sold_out";
  if (stock < 10) return "low_stock";
  return "available";
};

// Helper to atomically restore stock and accurately recompute status (single atomic pipeline write)
export const restoreProductStock = async (productId, quantity, options = {}) => {
  try {
    const numQty = Number(quantity) || 0;
    const { session, throwOnError = false } = options;
    const updated = await Product.findOneAndUpdate(
      { _id: productId },
      [
        {
          $set: {
            stock: { $add: [{ $ifNull: ["$stock", 0] }, numQty] },
          },
        },
        {
          $set: {
            status: {
              $cond: [
                { $lte: ["$stock", 0] },
                "sold_out",
                { $cond: [{ $lt: ["$stock", 10] }, "low_stock", "available"] },
              ],
            },
          },
        },
      ],
      { new: true, updatePipeline: true, ...(session ? { session } : {}) }
    );
    return updated;
  } catch (err) {
    console.error(`Failed to restore stock for product ${productId}:`, err);
    if (options?.throwOnError) throw err;
    return null;
  }
};

/**
 * Returns true only when the active MongoDB deployment supports multi-document ACID transactions.
 */
export const isTransactionSupportedTopology = (
  client = Order.db?.client || mongoose.connection.client
) => {
  const topologyType = client?.topology?.description?.type || "";
  return (
    topologyType === "ReplicaSetWithPrimary" ||
    topologyType === "ReplicaSetNoPrimary" ||
    topologyType === "Sharded"
  );
};

const recoveryOperationalStatus = {
  state: "uninitialized",
  transactionsSupported: false,
  unsafeMutationsBlocked: false,
  pendingCount: 0,
  lastRunAt: null,
  timedOut: false,
  lastError: null,
  activeRunId: 0,
  lastSummary: { attempted: 0, recovered: 0, failed: 0, skippedClaimed: 0 },
};

let recoveryRunSequence = 0;
let activeRecoverySweepPromise = null;
let isRecoveryShuttingDown = false;

export const getRecoveryOperationalStatus = () => ({
  ...recoveryOperationalStatus,
  lastSummary: { ...recoveryOperationalStatus.lastSummary },
});

export const isRecoverySweepActive = () => Boolean(activeRecoverySweepPromise);

export const beginRecoveryShutdown = () => {
  isRecoveryShuttingDown = true;
};

export const resetRecoveryShutdownState = () => {
  isRecoveryShuttingDown = false;
};

/**
 * Waits up to graceMs for any currently executing recovery sweep to finish committing
 * before database teardown during graceful process shutdown. Never blocks indefinitely.
 */
export const waitForActiveRecoverySweep = async (graceMs = 3000) => {
  beginRecoveryShutdown();
  const activePromise = activeRecoverySweepPromise;
  if (!activePromise) {
    return { waited: false, completed: true, timedOut: false };
  }

  let timer = null;
  try {
    return await Promise.race([
      activePromise.then(
        () => ({ waited: true, completed: true, timedOut: false }),
        () => ({ waited: true, completed: true, timedOut: false })
      ),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve({ waited: true, completed: false, timedOut: true }),
          Math.max(10, Number(graceMs) || 3000)
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const sanitizeRestorationError = (err) => {
  if (!err) return "Inventory restoration error.";
  if (err.publicMessage) return String(err.publicMessage).slice(0, 200);
  if (err.code === "STALE_RECOVERY_CLAIM") {
    return "Recovery claim expired or superseded by another worker.";
  }
  if (err.code === "TRANSACTION_REQUIRED") {
    return "Replica-set transaction support is required for crash-safe inventory restoration.";
  }
  if (err.code === 11000 || err.codeName === "DuplicateKey") {
    return "Duplicate restoration idempotency key conflict.";
  }
  if (typeof err.hasErrorLabel === "function" && err.hasErrorLabel("TransientTransactionError")) {
    return "Transient database transaction conflict; retry scheduled.";
  }
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500 && err.message) {
    return String(err.message).replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted]").slice(0, 200);
  }
  return "Internal storage or transaction error during stock restoration; retry scheduled.";
};

const buildTransactionRequiredError = (
  publicMessage = "Order cancellation requires a MongoDB replica set with multi-document transactions. Standalone MongoDB cannot guarantee crash-safe stock restoration."
) => {
  const err = new Error(publicMessage);
  err.statusCode = 503;
  err.code = "TRANSACTION_REQUIRED";
  err.publicMessage = publicMessage;
  return err;
};

/**
 * Atomically and idempotently restores product stock for a single cancelled order item.
 * MUST execute inside an active MongoDB replica-set transaction session alongside the Order update.
 * Persists a permanent idempotency key in StockRestorationLedger inside the same transaction,
 * avoiding both $slice eviction and unbounded arrays on Product documents.
 */
export const restoreProductStockIdempotent = async (
  productId,
  quantity,
  restorationKey,
  options = {}
) => {
  const { session = null, orderId = null, itemId = null } = options;

  if (!session || !isTransactionSupportedTopology()) {
    throw buildTransactionRequiredError(
      "Idempotent stock restoration requires an active MongoDB replica-set transaction session."
    );
  }

  const numQty = Number(quantity) || 0;
  if (!productId || !restorationKey || numQty <= 0) {
    return { applied: false, reason: "invalid_parameters" };
  }

  const parts = String(restorationKey).split(":");
  const resolvedOrderId =
    orderId || (parts[0] && mongoose.Types.ObjectId.isValid(parts[0]) ? parts[0] : null);
  const resolvedItemId =
    itemId || (parts[1] && mongoose.Types.ObjectId.isValid(parts[1]) ? parts[1] : null);

  if (!resolvedOrderId || !resolvedItemId) {
    return { applied: false, reason: "invalid_parameters" };
  }

  // 1. Check durable transactional ledger first (never prematurely evicted)
  const existingLedger = await StockRestorationLedger.findOne({ restorationKey })
    .session(session)
    .lean();
  if (existingLedger) {
    return {
      applied: false,
      reason:
        existingLedger.status === "product_missing" ? "product_missing" : "already_applied",
    };
  }

  // 2. Inspect target product inside the transaction
  const productDoc = await Product.findById(
    productId,
    "stock status appliedRestorations",
    { session }
  ).lean();

  if (!productDoc) {
    await StockRestorationLedger.create(
      [
        {
          restorationKey,
          order: resolvedOrderId,
          itemId: resolvedItemId,
          product: productId,
          quantity: numQty,
          status: "product_missing",
        },
      ],
      { session }
    );
    return { applied: false, reason: "product_missing" };
  }

  // Backward compatibility: honor pre-4D-D1B markers recorded on Product without double-incrementing
  if (
    Array.isArray(productDoc.appliedRestorations) &&
    productDoc.appliedRestorations.includes(restorationKey)
  ) {
    await StockRestorationLedger.create(
      [
        {
          restorationKey,
          order: resolvedOrderId,
          itemId: resolvedItemId,
          product: productId,
          quantity: numQty,
          status: "applied",
        },
      ],
      { session }
    );
    return { applied: false, reason: "already_applied" };
  }

  // 3. Record durable ledger entry + increment Product stock & recompute status inside the same transaction
  await StockRestorationLedger.create(
    [
      {
        restorationKey,
        order: resolvedOrderId,
        itemId: resolvedItemId,
        product: productId,
        quantity: numQty,
        status: "applied",
      },
    ],
    { session }
  );

  const updated = await Product.findOneAndUpdate(
    { _id: productId },
    [
      {
        $set: {
          stock: { $add: [{ $ifNull: ["$stock", 0] }, numQty] },
        },
      },
      {
        $set: {
          status: {
            $cond: [
              { $lte: ["$stock", 0] },
              "sold_out",
              { $cond: [{ $lt: ["$stock", 10] }, "low_stock", "available"] },
            ],
          },
        },
      },
    ],
    { new: true, updatePipeline: true, session }
  );

  if (!updated) {
    throw new Error(`Atomic stock restoration failed for product ${productId}`);
  }

  return { applied: true, product: updated };
};

/**
 * Shared atomic multi-product checkout executor requiring MongoDB replica-set or sharded transactions.
 * Validates products, decrements stock + recomputes status, calculates authoritative totals, and
 * persists the Order snapshot inside ONE ACID transaction (`session.withTransaction`).
 */
export const executeTransactionalCheckout = async ({
  buyerId,
  buyerName = "",
  buyerPhone = "",
  buyerEmail = "",
  items,
  shippingAddress,
  paymentMethod = "COD",
  deliverySlot = "",
  _testAfterProductIndex = null,
  _testBeforeCreateOrder = null,
  _testSimulateTransientConflictOnce = false,
}) => {
  if (!isTransactionSupportedTopology()) {
    throw buildTransactionRequiredError(
      "Order checkout requires a MongoDB replica set or sharded cluster with multi-document transactions. Standalone MongoDB cannot guarantee crash-safe inventory deduction."
    );
  }

  const parsedItems = [];
  for (const item of items) {
    const quantity = Math.max(1, parseInt(item.quantity || item.qty, 10) || 1);
    const productId = item.product || item.id || item._id;

    if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
      const badReq = new Error(`Invalid item format: missing or invalid product id for ${item.name}`);
      badReq.statusCode = 400;
      badReq.publicMessage = badReq.message;
      throw badReq;
    }

    parsedItems.push({
      productId,
      fallbackName: item.name,
      fallbackImage: item.image || item.img,
      quantity,
    });
  }

  const trackingId = `TF-ORD-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
  const shippingSnapshot = {
    name: shippingAddress.name || buyerName,
    phone: shippingAddress.phone || buyerPhone || "",
    email: shippingAddress.email || buyerEmail || "",
    address: shippingAddress.address,
    city: shippingAddress.city || "Mumbai",
    state: shippingAddress.state || "Maharashtra",
    pincode: shippingAddress.pincode || "400001",
    instructions: shippingAddress.instructions || deliverySlot || "",
  };

  let simulatedTransientTriggered = false;
  const session = await mongoose.startSession();
  let createdOrder = null;

  try {
    await session.withTransaction(async () => {
      const snapshotItems = [];
      let txnSubtotal = 0;

      for (let i = 0; i < parsedItems.length; i++) {
        const reqItem = parsedItems[i];
        if (typeof _testAfterProductIndex === "number" && i === _testAfterProductIndex) {
          throw new Error("Simulated failure during multi-product checkout deduction");
        }

        const updatedProduct = await Product.findOneAndUpdate(
          { _id: reqItem.productId, stock: { $gte: reqItem.quantity } },
          [
            {
              $set: {
                stock: { $subtract: ["$stock", reqItem.quantity] },
              },
            },
            {
              $set: {
                status: {
                  $cond: [
                    { $lte: ["$stock", 0] },
                    "sold_out",
                    { $cond: [{ $lt: ["$stock", 10] }, "low_stock", "available"] },
                  ],
                },
              },
            },
          ],
          { new: true, updatePipeline: true, session }
        );

        if (!updatedProduct) {
          const existingCheck = await Product.findById(
            reqItem.productId,
            "name stock unit",
            { session }
          ).lean();

          if (!existingCheck) {
            const notFoundErr = new Error(
              `Product "${reqItem.fallbackName || reqItem.productId}" is no longer available.`
            );
            notFoundErr.statusCode = 404;
            notFoundErr.publicMessage = notFoundErr.message;
            throw notFoundErr;
          }

          const stockErr = new Error(
            `Insufficient stock for "${existingCheck.name}". Available: ${existingCheck.stock} ${existingCheck.unit || "units"}, Requested: ${reqItem.quantity}`
          );
          stockErr.statusCode = 400;
          stockErr.publicMessage = stockErr.message;
          throw stockErr;
        }

        const trustedPrice = Number(updatedProduct.price);
        txnSubtotal += trustedPrice * reqItem.quantity;

        snapshotItems.push({
          product: updatedProduct._id,
          seller: updatedProduct.seller,
          name: updatedProduct.name,
          quantity: reqItem.quantity,
          price: trustedPrice,
          image: updatedProduct.images?.[0] || updatedProduct.image || reqItem.fallbackImage,
          unit: updatedProduct.unit || "kg",
          fulfillmentStatus: "pending",
        });
      }

      if (_testSimulateTransientConflictOnce && !simulatedTransientTriggered) {
        simulatedTransientTriggered = true;
        throw new mongoose.mongo.MongoServerError({
          message: "Simulated transient WriteConflict during checkout transaction",
          errmsg: "WriteConflict",
          code: 112,
          codeName: "WriteConflict",
          errorLabels: ["TransientTransactionError"],
        });
      }

      if (typeof _testBeforeCreateOrder === "function") {
        await _testBeforeCreateOrder({ session, snapshotItems });
      }

      const txnFinancials = calculateOrderFinancials(txnSubtotal);
      const [savedDoc] = await Order.create(
        [
          {
            buyer: buyerId,
            items: snapshotItems,
            subtotal: txnFinancials.subtotal,
            tax: txnFinancials.tax,
            deliveryFee: txnFinancials.deliveryFee,
            platformFee: txnFinancials.platformFee,
            totalAmount: txnFinancials.totalAmount,
            shippingAddress: shippingSnapshot,
            status: "pending",
            paymentMethod: (paymentMethod || "COD").toUpperCase(),
            // SEC-02: Never mark Card/UPI as paid merely on order selection. All orders start with pending payment.
            paymentStatus: "pending",
            trackingId,
          },
        ],
        { session }
      );
      createdOrder = savedDoc;
    });

    return createdOrder;
  } finally {
    await session.endSession();
  }
};

// @desc    Create new order with server-side validation & stock deduction
// @route   POST /api/orders
// @access  Private (Consumer / Admin)
export const createOrder = async (req, res) => {
  try {
    const { items, shippingAddress, paymentMethod, deliverySlot } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "Cart cannot be empty" });
    }

    if (!shippingAddress || !shippingAddress.address || !shippingAddress.phone) {
      return res.status(400).json({ message: "Valid shipping address and contact number required" });
    }

    const createdOrder = await executeTransactionalCheckout({
      buyerId: req.user._id,
      buyerName: req.user.name,
      buyerPhone: req.user.phone,
      buyerEmail: req.user.email,
      items,
      shippingAddress,
      paymentMethod,
      deliverySlot,
    });

    // Broadcast Real-time Order Notification to Admin and affected Seller rooms (SEC-04)
    const io = req.app.get("io");
    if (io && createdOrder) {
      const adminOrderPayload = {
        orderId: createdOrder._id,
        trackingId: createdOrder.trackingId,
        buyerName: req.user.name,
        totalAmount: createdOrder.totalAmount,
        itemCount: createdOrder.items.length,
        createdAt: createdOrder.createdAt,
      };
      // Emit to admin room
      io.to("admin_room").emit("new_order", adminOrderPayload);

      // Emit to affected farmers in their private user rooms
      const sellerIds = [...new Set(createdOrder.items.map((it) => it.seller?.toString()).filter(Boolean))];
      for (const sellerId of sellerIds) {
        io.to(`user_${sellerId}`).emit("new_order", {
          orderId: createdOrder._id,
          trackingId: createdOrder.trackingId,
          itemCount: createdOrder.items.filter((it) => it.seller?.toString() === sellerId).length,
          createdAt: createdOrder.createdAt,
        });
      }
    }

    return res.status(201).json(createdOrder);
  } catch (error) {
    console.error("Create Order Error:", error);
    const status = error.statusCode || 500;
    const message =
      status >= 500 && !error.publicMessage
        ? sanitizeRestorationError(error)
        : error.message || "Failed to place order";
    res
      .status(status)
      .json({ ...(error.code ? { code: error.code } : {}), message });
  }
};

// Valid item-level fulfillment statuses & strict forward state transitions
const VALID_ITEM_STATUSES = ["pending", "processing", "shipped", "delivered", "cancelled"];
const REQUIRED_PREV_ITEM_STATUS = {
  processing: "pending",
  shipped: "processing",
  delivered: "shipped",
};
const FORBIDDEN_FULFILLMENT_FIELDS = [
  "seller",
  "sellerId",
  "buyer",
  "buyerId",
  "owner",
  "ownership",
  "paymentStatus",
  "paymentMethod",
  "status",
  "orderStatus",
  "price",
  "quantity",
  "subtotal",
  "tax",
  "deliveryFee",
  "platformFee",
  "totalAmount",
  "items",
];

const normalizeLegacyItemStatus = (orderStatus) => {
  if (!orderStatus) return "pending";
  if (orderStatus === "completed") return "delivered";
  if (VALID_ITEM_STATUSES.includes(orderStatus)) return orderStatus;
  return "pending";
};

/**
 * Resolves the effective fulfillment status of a single order item,
 * safely falling back to parent order status on legacy items lacking `fulfillmentStatus`.
 */
export const getEffectiveItemStatus = (item, orderStatus) => {
  if (item?.fulfillmentStatus && VALID_ITEM_STATUSES.includes(item.fulfillmentStatus)) {
    return item.fulfillmentStatus;
  }
  return normalizeLegacyItemStatus(orderStatus);
};

/**
 * Derives aggregate order-level status deterministically from item-level fulfillment statuses:
 * - All items cancelled -> 'cancelled'
 * - Mixed cancelled and active items -> derived from active items only
 * - All active items delivered -> 'delivered' (or preserves 'completed' when paymentStatus === 'completed')
 * - Any active item shipped or delivered (while at least one active item is undelivered) -> 'shipped'
 * - Any active item processing (and none shipped/delivered) -> 'processing'
 * - All active items pending -> 'pending'
 */
export const deriveAggregateOrderStatus = (order) => {
  if (!order || !Array.isArray(order.items) || order.items.length === 0) {
    return order?.status || "pending";
  }

  const itemStatuses = order.items.map((item) => getEffectiveItemStatus(item, order.status));
  const activeStatuses = itemStatuses.filter((st) => st !== "cancelled");

  if (activeStatuses.length === 0) {
    return "cancelled";
  }

  if (activeStatuses.every((st) => st === "delivered")) {
    if (order.status === "completed" && order.paymentStatus === "completed") {
      return "completed";
    }
    return "delivered";
  }

  if (activeStatuses.some((st) => st === "shipped" || st === "delivered")) {
    return "shipped";
  }

  if (activeStatuses.some((st) => st === "processing")) {
    return "processing";
  }

  return "pending";
};

/**
 * Determines whether an order item belongs to the given farmer using trusted DB fields only.
 */
const isItemOwnedByFarmerServer = (item, farmerId, farmerProductIds = []) => {
  if (!item || !farmerId) return false;
  const farmerIdStr = farmerId.toString();

  // 1. Direct item.seller snapshot
  if (item.seller) {
    const sellerStr = (item.seller._id || item.seller).toString();
    if (sellerStr === farmerIdStr) return true;
    // If item.seller is explicitly recorded for a different farmer, never reassign via fallback
    return false;
  }

  // 2. Legacy seeded order missing item.seller -> trusted populated product.seller reference
  if (item.product?.seller) {
    const prodSellerStr = (item.product.seller._id || item.product.seller).toString();
    if (prodSellerStr === farmerIdStr) return true;
    return false;
  }

  // 3. Unpopulated product ID matched against DB-fetched farmerProductIds
  if (item.product && Array.isArray(farmerProductIds) && farmerProductIds.length > 0) {
    const prodIdStr = (item.product._id || item.product).toString();
    return farmerProductIds.some((pid) => pid && pid.toString() === prodIdStr);
  }

  return false;
};

/**
 * Builds a strict farmer-safe order projection:
 * - Includes ONLY items owned by the authenticated farmer
 * - Strips other sellers' items, PII, and order-level financials (totalAmount, deliveryFee, tax, platformFee)
 * - Computes `farmerSubtotal` from historical item prices and quantities
 * - Computes `farmerStatus` from the farmer's own items
 */
export const toFarmerOrderProjection = (order, farmerId, farmerProductIds = []) => {
  if (!order) return null;
  const farmerIdStr = farmerId.toString();

  const rawItems = Array.isArray(order.items) ? order.items : [];
  const ownedRawItems = rawItems.filter((item) =>
    isItemOwnedByFarmerServer(item, farmerIdStr, farmerProductIds)
  );
  const isMultiSeller = ownedRawItems.length < rawItems.length;

  const farmerItems = ownedRawItems.map((item) => {
    const effStatus = getEffectiveItemStatus(item, order.status);
    const price = Number(item.price) || 0;
    const quantity = Number(item.quantity) || 0;
    const resolvedProduct =
      item.product && typeof item.product === "object" && item.product._id
        ? {
            _id: item.product._id,
            name: item.product.name,
            category: item.product.category,
            images: item.product.images,
            image: item.product.image,
            unit: item.product.unit,
          }
        : item.product || null;

    return {
      _id: item._id,
      product: resolvedProduct,
      auction: item.auction || undefined,
      seller: (item.seller?._id || item.seller || farmerIdStr).toString(),
      name: item.name,
      quantity,
      price,
      lineTotal: round2(price * quantity),
      image: item.image || item.product?.images?.[0] || item.product?.image || "",
      unit: item.unit || item.product?.unit || "kg",
      fulfillmentStatus: effStatus,
    };
  });

  const farmerSubtotal = round2(
    farmerItems
      .filter((it) => it.fulfillmentStatus !== "cancelled")
      .reduce((sum, it) => sum + it.lineTotal, 0)
  );

  // Derive seller-specific fulfillment status from this farmer's items only
  const farmerStatus = deriveAggregateOrderStatus({
    items: farmerItems,
    status: order.status,
    paymentStatus: order.paymentStatus,
  });

  const buyerInfo = order.buyer
    ? {
        _id: order.buyer._id || order.buyer,
        name: order.buyer.name || order.shippingAddress?.name || "Customer",
        phone: order.buyer.phone || order.shippingAddress?.phone || "",
      }
    : null;

  const shippingInfo = order.shippingAddress
    ? {
        name: order.shippingAddress.name || "",
        phone: order.shippingAddress.phone || "",
        address: order.shippingAddress.address || "",
        city: order.shippingAddress.city || "",
        state: order.shippingAddress.state || "",
        pincode: order.shippingAddress.pincode || "",
        instructions: order.shippingAddress.instructions || "",
      }
    : undefined;

  return {
    _id: order._id,
    trackingId: order.trackingId,
    buyer: buyerInfo,
    shippingAddress: shippingInfo,
    items: farmerItems,
    farmerSubtotal,
    farmerStatus,
    isMultiSeller,
    status: order.status,
    paymentMethod: order.paymentMethod || "COD",
    paymentStatus: order.paymentStatus || "pending",
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
};

// @desc    Get logged in user orders
// @route   GET /api/orders/my
// @access  Private
export const getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({ buyer: req.user._id })
      .populate("items.product", "name category image price unit")
      .populate("items.seller", "name phone email")
      .sort({ createdAt: -1 });

    res.json(orders);
  } catch (error) {
    console.error("Get My Orders Error:", error);
    res.status(500).json({ message: error.message || "Failed to retrieve orders" });
  }
};

// @desc    Get orders for farmer's produce (strictly isolated projection)
// @route   GET /api/orders/farmer
// @access  Private (Farmer / Admin)
export const getFarmerOrders = async (req, res) => {
  try {
    const myProducts = await Product.find({ seller: req.user._id }).select("_id").lean();
    const myProductIds = myProducts.map((p) => p._id);

    const orders = await Order.find({
      $or: [
        { "items.product": { $in: myProductIds } },
        { "items.seller": req.user._id },
      ],
    })
      .populate("buyer", "name phone")
      .populate("items.product", "name category images image price unit seller")
      .sort({ createdAt: -1 })
      .lean();

    const isolatedOrders = orders
      .map((ord) => toFarmerOrderProjection(ord, req.user._id, myProductIds))
      .filter((ord) => ord && ord.items.length > 0);

    res.json(isolatedOrders);
  } catch (error) {
    console.error("Get Farmer Orders Error:", error);
    res.status(500).json({ message: error.message || "Failed to fetch farmer orders" });
  }
};

// @desc    Get single order by ID
// @route   GET /api/orders/:id
// @access  Private
export const getOrderById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    const order = await Order.findById(req.params.id)
      .populate("buyer", "name email phone")
      .populate("items.product", "name category images image price unit seller")
      .populate("items.seller", "name phone email")
      .lean();

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const isBuyer = order.buyer?._id?.toString() === req.user._id.toString();
    const isAdmin = req.user.role === "admin";

    const myProducts =
      req.user.role === "farmer"
        ? await Product.find({ seller: req.user._id }).select("_id").lean()
        : [];
    const myProductIds = myProducts.map((p) => p._id);

    const isSeller = order.items.some((item) =>
      isItemOwnedByFarmerServer(item, req.user._id, myProductIds)
    );

    if (!isBuyer && !isAdmin && !isSeller) {
      return res.status(403).json({ message: "Not authorized to view this order" });
    }

    // Farmer callers receive strict multi-seller isolated projection without other sellers' PII or cart totals
    if (req.user.role === "farmer" && !isBuyer && !isAdmin) {
      return res.json(toFarmerOrderProjection(order, req.user._id, myProductIds));
    }

    res.json(order);
  } catch (error) {
    console.error("Get Order By ID Error:", error);
    res.status(500).json({ message: error.message || "Failed to fetch order details" });
  }
};

/**
 * Builds the MongoDB aggregation pipeline stages for atomically deriving aggregate
 * `Order.status` from all items' `fulfillmentStatus` values in the same document write.
 */
const buildAggregateStatusPipelineStages = () => [
  {
    $set: {
      _activeStatuses: {
        $map: {
          input: {
            $filter: {
              input: "$items",
              as: "it",
              cond: { $ne: ["$$it.fulfillmentStatus", "cancelled"] },
            },
          },
          as: "act",
          in: "$$act.fulfillmentStatus",
        },
      },
    },
  },
  {
    $set: {
      status: {
        $cond: [
          { $eq: [{ $size: "$_activeStatuses" }, 0] },
          "cancelled",
          {
            $cond: [
              {
                $allElementsTrue: {
                  $map: {
                    input: "$_activeStatuses",
                    as: "s",
                    in: { $eq: ["$$s", "delivered"] },
                  },
                },
              },
              {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$status", "completed"] },
                      { $eq: ["$paymentStatus", "completed"] },
                    ],
                  },
                  "completed",
                  "delivered",
                ],
              },
              {
                $cond: [
                  {
                    $anyElementTrue: {
                      $map: {
                        input: "$_activeStatuses",
                        as: "s",
                        in: { $in: ["$$s", ["shipped", "delivered"]] },
                      },
                    },
                  },
                  "shipped",
                  {
                    $cond: [
                      {
                        $anyElementTrue: {
                          $map: {
                            input: "$_activeStatuses",
                            as: "s",
                            in: { $eq: ["$$s", "processing"] },
                          },
                        },
                      },
                      "processing",
                      "pending",
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  },
  { $unset: "_activeStatuses" },
];

/**
 * Optimistically synchronizes aggregate Order.status with strict retry exhaustion failure.
 * Never silently returns success with a stale status if retries exhaust.
 */
export const syncOrderAggregateStatus = async (orderId, maxRetries = 3, deps = {}) => {
  const findOrder =
    deps.findOrder ||
    ((id) =>
      Order.findById(id)
        .populate("buyer", "name phone")
        .populate("items.product", "name category images image price unit seller")
        .lean());
  const updateOrder =
    deps.updateOrder ||
    ((id, updatedAt, derivedStatus) =>
      Order.findOneAndUpdate(
        { _id: id, updatedAt },
        { $set: { status: derivedStatus } },
        { new: true }
      )
        .populate("buyer", "name phone")
        .populate("items.product", "name category images image price unit seller")
        .lean());

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const candidate = await findOrder(orderId);
    if (!candidate) {
      const notFoundErr = new Error("Order not found during aggregate status synchronization.");
      notFoundErr.statusCode = 404;
      throw notFoundErr;
    }

    const derivedStatus = deriveAggregateOrderStatus(candidate);
    if (candidate.status === derivedStatus) {
      return candidate;
    }

    const synced = await updateOrder(candidate._id, candidate.updatedAt, derivedStatus);
    if (synced) {
      return synced;
    }
  }

  const syncErr = new Error(
    "Aggregate order status synchronization exhausted retries due to concurrent updates."
  );
  syncErr.statusCode = 409;
  throw syncErr;
};

const initializedLedgerClients = new WeakSet();

const ensureLedgerCollectionInitialized = async () => {
  const client = Order.db?.client || mongoose.connection.client;
  if (client && initializedLedgerClients.has(client)) return;
  try {
    await StockRestorationLedger.createCollection();
  } catch (err) {
    // NamespaceExists (48) is expected when collection already exists
    if (err?.code !== 48 && err?.codeName !== "NamespaceExists") {
      throw err;
    }
  }
  await StockRestorationLedger.ensureIndexes();
  if (client) initializedLedgerClients.add(client);
};

const buildStaleClaimError = () => {
  const err = new Error("Recovery claim expired or was superseded by another worker.");
  err.statusCode = 409;
  err.code = "STALE_RECOVERY_CLAIM";
  err.publicMessage = "Recovery claim expired or was superseded by another worker.";
  return err;
};

/**
 * Recovers and completes pending/failed/expired-lease stock restorations for a cancelled order.
 * Uses an atomic claim/lease with unique claimToken and expiry, then executes item restorations
 * + StockRestorationLedger writes + Order item/status finalization inside one MongoDB
 * replica-set transaction. Stale workers can never overwrite completed or newer claims.
 */
export const recoverOrderStockRestoration = async (orderId, options = {}) => {
  const {
    restoreFn = restoreProductStockIdempotent,
    leaseMs = 30_000,
    claimToken = crypto.randomUUID(),
    _testBeforeTransaction = null,
    _testAfterItemCount = null,
  } = options;

  if (!isTransactionSupportedTopology()) {
    throw buildTransactionRequiredError(
      "Stock restoration recovery requires a MongoDB replica set with multi-document transactions."
    );
  }

  await ensureLedgerCollectionInitialized();

  const existingOrder = await Order.findById(orderId).lean();
  if (!existingOrder) {
    const notFoundErr = new Error("Order not found for stock restoration recovery.");
    notFoundErr.statusCode = 404;
    throw notFoundErr;
  }

  if (existingOrder.status !== "cancelled") {
    return { recovered: false, reason: "not_cancelled", order: existingOrder };
  }

  const prePendingCount = (existingOrder.items || []).filter(
    (it) => it.stockRestorationState === "pending"
  ).length;

  if (
    ["completed", "completed_with_missing_products", "legacy_reconciled"].includes(
      existingOrder.stockRestorationStatus
    ) &&
    prePendingCount === 0
  ) {
    const missingCount = (existingOrder.items || []).filter(
      (it) => it.stockRestorationState === "product_missing"
    ).length;
    return {
      recovered: true,
      alreadyCompleted: true,
      restoredCount: 0,
      missingProductCount: missingCount,
      order: existingOrder,
    };
  }

  // Acquire atomic lease claim only if pending/failed or existing in_progress lease is expired
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.max(100, Number(leaseMs) || 30_000));

  const claimed = await Order.findOneAndUpdate(
    {
      _id: orderId,
      status: "cancelled",
      $or: [
        { stockRestorationStatus: { $in: ["pending", "failed"] } },
        {
          stockRestorationStatus: "in_progress",
          $or: [
            { stockRestorationClaimExpiresAt: { $lte: now } },
            { stockRestorationClaimExpiresAt: null },
          ],
        },
      ],
    },
    {
      $set: {
        stockRestorationStatus: "in_progress",
        stockRestorationClaimToken: claimToken,
        stockRestorationClaimExpiresAt: expiresAt,
      },
      $inc: { stockRestorationAttempts: 1 },
    },
    { new: true }
  ).lean();

  if (!claimed) {
    const latest = await Order.findById(orderId).lean();
    if (
      latest &&
      ["completed", "completed_with_missing_products", "legacy_reconciled"].includes(
        latest.stockRestorationStatus
      )
    ) {
      return { recovered: true, alreadyCompleted: true, restoredCount: 0, order: latest };
    }
    return { recovered: false, reason: "already_claimed", order: latest };
  }

  const session = await mongoose.startSession();
  try {
    if (typeof _testBeforeTransaction === "function") {
      await _testBeforeTransaction({ claimToken, orderId, claimed });
    }

    let finalOrder = null;
    let restoredNow = 0;
    let missingNow = 0;

    await session.withTransaction(async () => {
      restoredNow = 0;
      missingNow = 0;

      const freshOrder = await Order.findOne(
        {
          _id: orderId,
          status: "cancelled",
          stockRestorationStatus: "in_progress",
          stockRestorationClaimToken: claimToken,
        },
        null,
        { session }
      ).lean();

      if (!freshOrder) {
        throw buildStaleClaimError();
      }

      const pendingItems = (freshOrder.items || []).filter(
        (it) => it.stockRestorationState === "pending"
      );

      for (let i = 0; i < pendingItems.length; i++) {
        const item = pendingItems[i];
        if (typeof _testAfterItemCount === "number" && i === _testAfterItemCount) {
          throw new Error("Simulated failure inside recovery transaction");
        }

        let nextItemState = "restored";
        if (!item.product) {
          nextItemState = "product_missing";
          missingNow++;
        } else {
          const restorationKey = `${freshOrder._id.toString()}:${item._id.toString()}`;
          const res = await restoreFn(item.product, item.quantity, restorationKey, {
            session,
            orderId: freshOrder._id,
            itemId: item._id,
          });
          if (res && res.reason === "product_missing") {
            nextItemState = "product_missing";
            missingNow++;
          } else {
            restoredNow++;
          }
        }

        const itemUpdate = await Order.updateOne(
          {
            _id: freshOrder._id,
            stockRestorationStatus: "in_progress",
            stockRestorationClaimToken: claimToken,
            items: {
              $elemMatch: {
                _id: item._id,
                stockRestorationState: "pending",
              },
            },
          },
          {
            $set: { "items.$.stockRestorationState": nextItemState },
          },
          { session }
        );

        if (itemUpdate.matchedCount !== 1) {
          throw buildStaleClaimError();
        }
      }

      const afterItems = await Order.findOne(
        {
          _id: freshOrder._id,
          stockRestorationStatus: "in_progress",
          stockRestorationClaimToken: claimToken,
        },
        null,
        { session }
      ).lean();

      if (!afterItems) {
        throw buildStaleClaimError();
      }

      const remainingPending = (afterItems.items || []).filter(
        (it) => it.stockRestorationState === "pending"
      ).length;
      if (remainingPending > 0) {
        throw new Error(`Cannot finalize order recovery with ${remainingPending} pending item(s).`);
      }

      const totalMissingProducts = (afterItems.items || []).filter(
        (it) => it.stockRestorationState === "product_missing"
      ).length;

      const finalStatus =
        totalMissingProducts > 0 ? "completed_with_missing_products" : "completed";
      const finalErrorMsg =
        totalMissingProducts > 0
          ? `Partial inventory restoration: ${totalMissingProducts} item(s) could not restore stock because referenced product(s) no longer exist.`
          : "";

      finalOrder = await Order.findOneAndUpdate(
        {
          _id: freshOrder._id,
          stockRestorationStatus: "in_progress",
          stockRestorationClaimToken: claimToken,
        },
        {
          $set: {
            stockRestorationStatus: finalStatus,
            stockRestorationError: finalErrorMsg,
            stockRestorationClaimToken: null,
            stockRestorationClaimExpiresAt: null,
            stockRestorationNextRetryAt: null,
            stockRestorationLastCompletedAt: new Date(),
          },
        },
        { new: true, session }
      ).lean();

      if (!finalOrder) {
        throw buildStaleClaimError();
      }
    });

    return {
      recovered: true,
      restoredCount: restoredNow,
      missingProductCount: missingNow,
      order: finalOrder,
    };
  } catch (err) {
    if (err?.code !== "STALE_RECOVERY_CLAIM") {
      try {
        const attempts = Math.max(1, Number(claimed.stockRestorationAttempts) || 1);
        const backoffMs = Math.min(60_000, 1000 * Math.pow(2, Math.min(attempts, 6)));
        await Order.updateOne(
          {
            _id: orderId,
            stockRestorationStatus: "in_progress",
            stockRestorationClaimToken: claimToken,
          },
          {
            $set: {
              stockRestorationStatus: "failed",
              stockRestorationError: sanitizeRestorationError(err),
              stockRestorationClaimToken: null,
              stockRestorationClaimExpiresAt: null,
              stockRestorationNextRetryAt: new Date(Date.now() + backoffMs),
            },
          }
        );
      } catch (markErr) {
        console.error("Failed to record stockRestorationError marker:", markErr.message);
      }
    }
    throw err;
  } finally {
    await session.endSession();
  }
};

const markRecoveryTimedOut = (expectedRunId, budgetMs) => {
  if (recoveryOperationalStatus.activeRunId !== expectedRunId) return false;
  if (recoveryOperationalStatus.state !== "recovering") return false;
  recoveryOperationalStatus.state = "timed_out";
  recoveryOperationalStatus.timedOut = true;
  recoveryOperationalStatus.lastRunAt = new Date();
  recoveryOperationalStatus.lastError = `Startup stock restoration recovery exceeded ${budgetMs}ms budget; background sweep will resume.`;
  return true;
};

/**
 * Deterministically drains ALL pending, failed, and expired-lease cancelled-order stock restorations
 * across batches (never silently truncated at 100). Uses keyset _id pagination, AbortSignal cancellation,
 * and single-flight sweep tracking so timed-out sweeps cannot run concurrently with periodic sweeps.
 */
export const recoverPendingOrderRestorations = async (options = {}) => {
  const {
    batchSize = 50,
    respectBackoff = false,
    maxDurationMs = 0,
    leaseMs = 30_000,
    signal = null,
    skipIfRunning = false,
    _runId = null,
    _testBeforeOrderRecovery = null,
    _testAfterOrderRecovery = null,
    _testOnSweepStart = null,
    _ignoreShutdownForTest = false,
  } = options;

  if (isRecoveryShuttingDown && !_ignoreShutdownForTest) {
    return {
      skipped: true,
      reason: "shutting_down",
      attempted: 0,
      recovered: 0,
      failed: 0,
      skippedClaimed: 0,
      timedOut: false,
    };
  }

  if (skipIfRunning && activeRecoverySweepPromise) {
    return {
      skipped: true,
      reason: "sweep_already_in_progress",
      attempted: 0,
      recovered: 0,
      failed: 0,
      skippedClaimed: 0,
      timedOut: false,
    };
  }

  const runId = _runId || ++recoveryRunSequence;

  const executeSweep = async () => {
    const supportsTxn = isTransactionSupportedTopology();
    const baseEligibleOr = [
      { stockRestorationStatus: { $in: ["pending", "failed"] } },
      {
        stockRestorationStatus: "in_progress",
        $or: [
          { stockRestorationClaimExpiresAt: { $lte: new Date() } },
          { stockRestorationClaimExpiresAt: null },
        ],
      },
    ];

    if (!supportsTxn) {
      const pendingCount = await Order.countDocuments({
        status: "cancelled",
        $or: baseEligibleOr,
      });
      if (recoveryOperationalStatus.activeRunId <= runId) {
        recoveryOperationalStatus.activeRunId = runId;
        recoveryOperationalStatus.transactionsSupported = false;
        recoveryOperationalStatus.unsafeMutationsBlocked = true;
        recoveryOperationalStatus.pendingCount = pendingCount;
        recoveryOperationalStatus.lastRunAt = new Date();
        recoveryOperationalStatus.timedOut = false;
        recoveryOperationalStatus.state =
          pendingCount > 0 ? "blocked_standalone_no_transactions" : "standalone_no_transactions";
        recoveryOperationalStatus.lastError =
          "Standalone MongoDB lacks multi-document transactions; crash-safe cancellation and stock recovery require a replica set.";
      }
      return {
        skipped: true,
        reason: "transactions_unsupported",
        pendingCount,
        attempted: 0,
        recovered: 0,
        failed: 0,
        skippedClaimed: 0,
        timedOut: false,
      };
    }

    if (recoveryOperationalStatus.activeRunId < runId) {
      recoveryOperationalStatus.activeRunId = runId;
    }
    if (recoveryOperationalStatus.activeRunId === runId) {
      recoveryOperationalStatus.state = "recovering";
      recoveryOperationalStatus.transactionsSupported = true;
      recoveryOperationalStatus.unsafeMutationsBlocked = false;
      recoveryOperationalStatus.timedOut = false;
      recoveryOperationalStatus.lastError = null;
    }

    const startedAt = Date.now();
    let lastSeenId = null;
    let attempted = 0;
    let recovered = 0;
    let failed = 0;
    let skippedClaimed = 0;
    let timedOut = false;

    if (typeof _testOnSweepStart === "function") {
      await _testOnSweepStart({ runId });
    }

    while (true) {
      if (
        (isRecoveryShuttingDown && !_ignoreShutdownForTest) ||
        signal?.aborted ||
        (maxDurationMs > 0 && Date.now() - startedAt >= maxDurationMs)
      ) {
        timedOut = true;
        break;
      }

      const now = new Date();
      const andFilters = [
        {
          $or: [
            { stockRestorationStatus: { $in: ["pending", "failed"] } },
            {
              stockRestorationStatus: "in_progress",
              $or: [
                { stockRestorationClaimExpiresAt: { $lte: now } },
                { stockRestorationClaimExpiresAt: null },
              ],
            },
          ],
        },
      ];

      if (respectBackoff) {
        andFilters.push({
          $or: [
            { stockRestorationNextRetryAt: null },
            { stockRestorationNextRetryAt: { $exists: false } },
            { stockRestorationNextRetryAt: { $lte: now } },
          ],
        });
      }

      if (lastSeenId) {
        andFilters.push({ _id: { $gt: lastSeenId } });
      }

      const batch = await Order.find({
        status: "cancelled",
        $and: andFilters,
      })
        .sort({ _id: 1 })
        .limit(Math.max(1, Number(batchSize) || 50))
        .select("_id")
        .lean();

      if (batch.length === 0) break;

      for (let i = 0; i < batch.length; i++) {
        const ord = batch[i];
        lastSeenId = ord._id;

        if (
          (isRecoveryShuttingDown && !_ignoreShutdownForTest) ||
          signal?.aborted ||
          (maxDurationMs > 0 && Date.now() - startedAt >= maxDurationMs)
        ) {
          timedOut = true;
          break;
        }

        if (typeof _testBeforeOrderRecovery === "function") {
          await _testBeforeOrderRecovery({ orderId: ord._id, attempted, signal });
          if ((isRecoveryShuttingDown && !_ignoreShutdownForTest) || signal?.aborted) {
            timedOut = true;
            break;
          }
        }

        attempted++;
        try {
          const res = await recoverOrderStockRestoration(ord._id, { leaseMs });
          if (res.recovered) {
            recovered++;
          } else if (res.reason === "already_claimed") {
            skippedClaimed++;
          }
        } catch (err) {
          failed++;
          console.error(
            `Stock restoration recovery failed for order ${ord._id}:`,
            sanitizeRestorationError(err)
          );
        }

        if (typeof _testAfterOrderRecovery === "function") {
          await _testAfterOrderRecovery({ orderId: ord._id, attempted, recovered, signal });
        }
      }

      if (timedOut) break;
    }

    const remainingCount = await Order.countDocuments({
      status: "cancelled",
      $or: [
        { stockRestorationStatus: { $in: ["pending", "failed"] } },
        {
          stockRestorationStatus: "in_progress",
          $or: [
            { stockRestorationClaimExpiresAt: { $lte: new Date() } },
            { stockRestorationClaimExpiresAt: null },
          ],
        },
      ],
    });

    if (recoveryOperationalStatus.activeRunId === runId) {
      recoveryOperationalStatus.pendingCount = remainingCount;
      recoveryOperationalStatus.lastRunAt = new Date();
      recoveryOperationalStatus.lastSummary = { attempted, recovered, failed, skippedClaimed };

      if ((timedOut || signal?.aborted) && (remainingCount > 0 || failed > 0)) {
        recoveryOperationalStatus.timedOut = true;
        recoveryOperationalStatus.state = "timed_out";
        recoveryOperationalStatus.lastError =
          "Startup recovery reached configured time budget; background sweep will continue.";
      } else if (failed > 0 || remainingCount > 0) {
        recoveryOperationalStatus.timedOut = false;
        recoveryOperationalStatus.state = "degraded";
        recoveryOperationalStatus.lastError = `${remainingCount} order(s) still require stock restoration recovery.`;
      } else {
        recoveryOperationalStatus.timedOut = false;
        recoveryOperationalStatus.state = "healthy";
        recoveryOperationalStatus.lastError = null;
      }
    }

    return {
      attempted,
      recovered,
      failed,
      skippedClaimed,
      remainingCount,
      timedOut: Boolean((timedOut || signal?.aborted) && (remainingCount > 0 || failed > 0)),
    };
  };

  while (activeRecoverySweepPromise) {
    if (skipIfRunning) {
      return {
        skipped: true,
        reason: "sweep_already_in_progress",
        attempted: 0,
        recovered: 0,
        failed: 0,
        skippedClaimed: 0,
        timedOut: false,
      };
    }
    await activeRecoverySweepPromise.catch(() => {});
    if (isRecoveryShuttingDown && !_ignoreShutdownForTest) {
      return {
        skipped: true,
        reason: "shutting_down",
        attempted: 0,
        recovered: 0,
        failed: 0,
        skippedClaimed: 0,
        timedOut: false,
      };
    }
  }

  const runPromise = executeSweep();
  activeRecoverySweepPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (activeRecoverySweepPromise === runPromise) {
      activeRecoverySweepPromise = null;
    }
  }
};

/**
 * Runs startup restoration recovery within a strict timeout budget using AbortController.
 * Immediately marks operational health state as 'timed_out' if the budget expires, aborts
 * remaining iterations, and returns without hanging HTTP server boot.
 */
export const runBoundedStartupRecovery = async (options = {}) => {
  const budgetMs = Math.max(
    50,
    Number(options.timeoutMs ?? process.env.STARTUP_RECOVERY_TIMEOUT_MS) || 10000
  );
  const abortController = new AbortController();
  const runId = ++recoveryRunSequence;

  let timeoutHandle = null;
  let timedOutAtRace = false;

  const recoveryPromise = recoverPendingOrderRestorations({
    batchSize: options.batchSize || 50,
    respectBackoff: false,
    maxDurationMs: options.maxDurationMs ?? Math.max(50, budgetMs - 50),
    leaseMs: options.leaseMs || 30_000,
    signal: abortController.signal,
    _runId: runId,
    _testBeforeOrderRecovery: options._testBeforeOrderRecovery || null,
    _testAfterOrderRecovery: options._testAfterOrderRecovery || null,
  });

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOutAtRace = true;
      abortController.abort();
      markRecoveryTimedOut(runId, budgetMs);
      const err = new Error(`Startup stock restoration recovery exceeded ${budgetMs}ms budget`);
      err.code = "STARTUP_RECOVERY_TIMEOUT";
      reject(err);
    }, budgetMs);
    timeoutHandle.unref?.();
  });

  try {
    const res = await Promise.race([recoveryPromise, timeoutPromise]);
    if (res?.skipped) {
      console.warn(
        `[STOCK RECOVERY NOTICE] ${res.reason}: ${res.pendingCount} pending order(s). Standalone MongoDB disables crash-safe cancellation/recovery until configured as a replica set.`
      );
    } else if (res?.attempted > 0 || res?.timedOut) {
      console.log(
        `Stock restoration boot recovery: ${res.recovered}/${res.attempted} recovered, ${res.failed} failed, remaining=${res.remainingCount}, timedOut=${Boolean(res.timedOut)}`
      );
    }
    return {
      ...res,
      timedOut: Boolean(res?.timedOut),
      backgroundPromise: recoveryPromise,
    };
  } catch (recErr) {
    if (timedOutAtRace) {
      markRecoveryTimedOut(runId, budgetMs);
    }
    console.error("Stock restoration boot recovery warning:", recErr.message);
    return {
      timedOut: true,
      error: sanitizeRestorationError(recErr),
      backgroundPromise: recoveryPromise,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
};

/**
 * Shared atomic cancellation executor requiring MongoDB replica-set transactions.
 * Cancels the order, increments all affected products atomically, writes durable
 * StockRestorationLedger entries, marks item restoration states, and sets final Order restoration
 * status inside ONE ACID multi-document transaction.
 * Standalone MongoDB topologies are safely rejected (503) before mutating any state.
 */
export const executeCrashSafeCancellation = async (
  order,
  allowedStatusFilter,
  options = {}
) => {
  const {
    restoreFn = restoreProductStockIdempotent,
    _testAfterItemCount = null,
    _testBeforeCommit = null,
  } = options;

  if (!isTransactionSupportedTopology()) {
    throw buildTransactionRequiredError();
  }

  await ensureLedgerCollectionInitialized();

  const activeItemIds = (order.items || [])
    .filter((it) => getEffectiveItemStatus(it, order.status) !== "cancelled")
    .map((it) => it._id);

  const baseCancelFilter = {
    _id: order._id,
    status: allowedStatusFilter,
    items: {
      $not: {
        $elemMatch: { fulfillmentStatus: { $in: ["shipped", "delivered"] } },
      },
    },
  };

  const baseCancelUpdate =
    activeItemIds.length > 0
      ? {
          $set: {
            status: "cancelled",
            stockRestorationStatus: "in_progress",
            stockRestorationError: "",
            stockRestorationClaimToken: null,
            stockRestorationClaimExpiresAt: null,
            "items.$[active].fulfillmentStatus": "cancelled",
            "items.$[active].stockRestorationState": "pending",
            ...(order.paymentStatus === "completed" ? { paymentStatus: "refunded" } : {}),
          },
        }
      : {
          $set: {
            status: "cancelled",
            stockRestorationStatus: "completed",
            stockRestorationError: "",
            stockRestorationClaimToken: null,
            stockRestorationClaimExpiresAt: null,
            stockRestorationLastCompletedAt: new Date(),
            ...(order.paymentStatus === "completed" ? { paymentStatus: "refunded" } : {}),
          },
        };

  const cancelArrayFilters =
    activeItemIds.length > 0
      ? [
          {
            "active._id": { $in: activeItemIds },
            "active.fulfillmentStatus": { $in: ["pending", "processing", null] },
          },
        ]
      : undefined;

  const session = await mongoose.startSession();
  try {
    let finalCancelledOrder = null;

    await session.withTransaction(async () => {
      const cancelledDoc = await Order.findOneAndUpdate(
        baseCancelFilter,
        baseCancelUpdate,
        {
          new: true,
          session,
          ...(cancelArrayFilters ? { arrayFilters: cancelArrayFilters } : {}),
        }
      );

      if (!cancelledDoc) {
        const conflictErr = new Error(
          "Order cannot be cancelled because its fulfillment status changed concurrently."
        );
        conflictErr.statusCode = 409;
        throw conflictErr;
      }

      if (activeItemIds.length === 0) {
        if (cancelledDoc.paymentStatus === "completed") {
          finalCancelledOrder = await Order.findByIdAndUpdate(
            cancelledDoc._id,
            { $set: { paymentStatus: "refunded" } },
            { new: true, session }
          ).lean();
        } else {
          finalCancelledOrder = cancelledDoc.toObject();
        }
        return;
      }

      const activeIdSet = new Set(activeItemIds.map((id) => id.toString()));
      const itemsToRestore = (cancelledDoc.items || []).filter(
        (it) => activeIdSet.has(it._id.toString()) && it.stockRestorationState === "pending"
      );

      let missingCount = 0;

      for (let i = 0; i < itemsToRestore.length; i++) {
        const item = itemsToRestore[i];
        if (typeof _testAfterItemCount === "number" && i === _testAfterItemCount) {
          throw new Error("Simulated failure inside cancellation transaction");
        }

        let nextItemState = "restored";
        if (!item.product) {
          nextItemState = "product_missing";
          missingCount++;
        } else {
          const restorationKey = `${cancelledDoc._id.toString()}:${item._id.toString()}`;
          const res = await restoreFn(item.product, item.quantity, restorationKey, {
            session,
            orderId: cancelledDoc._id,
            itemId: item._id,
          });
          if (res && res.reason === "product_missing") {
            nextItemState = "product_missing";
            missingCount++;
          }
        }

        await Order.updateOne(
          { _id: cancelledDoc._id, "items._id": item._id },
          { $set: { "items.$.stockRestorationState": nextItemState } },
          { session }
        );
      }

      const afterItemsDoc = await Order.findById(cancelledDoc._id, null, { session }).lean();
      const remainingPending = (afterItemsDoc.items || []).filter(
        (it) => it.stockRestorationState === "pending"
      ).length;
      if (remainingPending > 0) {
        throw new Error(`Cannot complete cancellation while ${remainingPending} item(s) remain unrestored.`);
      }

      const totalMissingProducts = (afterItemsDoc.items || []).filter(
        (it) => it.stockRestorationState === "product_missing"
      ).length;

      const finalRestorationStatus =
        totalMissingProducts > 0 || missingCount > 0
          ? "completed_with_missing_products"
          : "completed";
      const finalRestorationError =
        totalMissingProducts > 0
          ? `Partial inventory restoration: ${totalMissingProducts} item(s) could not restore stock because referenced product(s) no longer exist.`
          : "";

      finalCancelledOrder = await Order.findByIdAndUpdate(
        cancelledDoc._id,
        {
          $set: {
            stockRestorationStatus: finalRestorationStatus,
            stockRestorationError: finalRestorationError,
            stockRestorationNextRetryAt: null,
            stockRestorationLastCompletedAt: new Date(),
            ...(cancelledDoc.paymentStatus === "completed" ? { paymentStatus: "refunded" } : {}),
          },
        },
        { new: true, session }
      ).lean();

      if (typeof _testBeforeCommit === "function") {
        await _testBeforeCommit({ order: finalCancelledOrder, session });
      }
    });

    return finalCancelledOrder;
  } finally {
    await session.endSession();
  }
};

/**
 * Explicit audit & reconciliation utility for pre-4D-D1 legacy cancelled orders whose
 * stockRestorationStatus is "not_needed" / missing and item stockRestorationState is "none" / missing.
 * Pre-D1 cancellation restored stock synchronously BEFORE saving status="cancelled", so these orders
 * must NEVER be blindly restored automatically.
 */
export const auditAndReconcileLegacyCancelledOrders = async (options = {}) => {
  const {
    dryRun = true,
    approveRestoreOrderIds = [],
    _testSimulateTransientConflictOnce = false,
  } = options;
  const approvedSet = new Set(approveRestoreOrderIds.map((id) => id.toString()));
  let transientSimulated = false;

  if (!dryRun && !isTransactionSupportedTopology()) {
    throw buildTransactionRequiredError(
      "Applying legacy cancelled-order reconciliation requires MongoDB replica-set transactions."
    );
  }

  const legacyOrders = await Order.find({
    status: "cancelled",
    $or: [
      { stockRestorationStatus: "not_needed" },
      { stockRestorationStatus: { $exists: false } },
      { stockRestorationStatus: null },
    ],
  })
    .sort({ _id: 1 })
    .lean();

  const report = {
    dryRun,
    totalScanned: legacyOrders.length,
    alreadyTrackedCount: 0,
    legacyAssumedRestoredCount: 0,
    missingProductCount: 0,
    reconciledOrdersCount: 0,
    restoredOrdersCount: 0,
    findings: [],
  };

  for (const order of legacyOrders) {
    const orderIdStr = order._id.toString();
    const itemDiagnostics = [];

    for (const item of order.items || []) {
      const restorationKey = `${orderIdStr}:${item._id.toString()}`;
      const ledgerExists = await StockRestorationLedger.exists({ restorationKey });
      const prodDoc = item.product
        ? await Product.findById(item.product, "appliedRestorations stock name").lean()
        : null;
      const inLegacyProdArray =
        Boolean(prodDoc?.appliedRestorations?.includes(restorationKey));

      let classification = "legacy_pre_d1_assumed_restored";
      if (ledgerExists || inLegacyProdArray || item.stockRestorationState === "restored") {
        classification = "already_has_idempotency_key";
      } else if (!prodDoc) {
        classification = "referenced_product_missing";
      }

      itemDiagnostics.push({
        itemId: item._id.toString(),
        productId: item.product?.toString() || null,
        quantity: item.quantity,
        currentItemState: item.stockRestorationState || "none",
        classification,
      });
    }

    const hasMissing = itemDiagnostics.some((d) => d.classification === "referenced_product_missing");
    const allTracked =
      itemDiagnostics.length > 0 &&
      itemDiagnostics.every((d) => d.classification === "already_has_idempotency_key");

    if (allTracked) report.alreadyTrackedCount++;
    else report.legacyAssumedRestoredCount++;
    if (hasMissing) report.missingProductCount++;

    const action = approvedSet.has(orderIdStr)
      ? "explicit_restore_requested"
      : allTracked
      ? "mark_completed"
      : "mark_legacy_reconciled_no_stock_change";

    report.findings.push({
      orderId: orderIdStr,
      trackingId: order.trackingId || null,
      stockRestorationStatus: order.stockRestorationStatus || "not_needed",
      recommendedAction: action,
      items: itemDiagnostics,
    });

    if (dryRun) continue;

    await ensureLedgerCollectionInitialized();
    const session = await mongoose.startSession();
    try {
      let didRestoreOrder = false;
      let didReconcileOrder = false;

      await session.withTransaction(async () => {
        didRestoreOrder = false;
        didReconcileOrder = false;

        if (_testSimulateTransientConflictOnce && !transientSimulated) {
          transientSimulated = true;
          throw new mongoose.mongo.MongoServerError({
            message: "Simulated transient WriteConflict during legacy reconciliation",
            errmsg: "WriteConflict",
            code: 112,
            codeName: "WriteConflict",
            errorLabels: ["TransientTransactionError"],
          });
        }

        if (approvedSet.has(orderIdStr)) {
          // Operator explicitly approved restoration after manual stock verification
          let missingItems = 0;
          for (const item of order.items || []) {
            if (!item.product) {
              missingItems++;
              await Order.updateOne(
                { _id: order._id, "items._id": item._id },
                { $set: { "items.$.stockRestorationState": "product_missing" } },
                { session }
              );
              continue;
            }
            const res = await restoreProductStockIdempotent(
              item.product,
              item.quantity,
              `${orderIdStr}:${item._id.toString()}`,
              { session, orderId: order._id, itemId: item._id }
            );
            const itemState = res.reason === "product_missing" ? "product_missing" : "restored";
            if (itemState === "product_missing") missingItems++;
            await Order.updateOne(
              { _id: order._id, "items._id": item._id },
              { $set: { "items.$.stockRestorationState": itemState } },
              { session }
            );
          }
          await Order.updateOne(
            { _id: order._id },
            {
              $set: {
                stockRestorationStatus:
                  missingItems > 0 ? "completed_with_missing_products" : "completed",
                stockRestorationError:
                  missingItems > 0
                    ? `Partial inventory restoration: ${missingItems} item(s) referenced missing products.`
                    : "",
                stockRestorationLastCompletedAt: new Date(),
              },
            },
            { session }
          );
          didRestoreOrder = true;
        } else {
          // Safe per-item reconciliation without touching Product stock or overwriting already-restored markers
          const orderItems = order.items || [];
          const hasAssumedRestored = itemDiagnostics.some(
            (d) => d.classification === "legacy_pre_d1_assumed_restored"
          );

          for (const diag of itemDiagnostics) {
            const targetItemState =
              diag.classification === "already_has_idempotency_key"
                ? "restored"
                : diag.classification === "referenced_product_missing"
                ? "product_missing"
                : "legacy_reconciled";

            const rawItem = orderItems.find((it) => it._id.toString() === diag.itemId);
            if (!rawItem?.stockRestorationState || rawItem.stockRestorationState !== targetItemState) {
              await Order.updateOne(
                { _id: order._id, "items._id": diag.itemId },
                { $set: { "items.$.stockRestorationState": targetItemState } },
                { session }
              );
            }
          }

          const finalOrderStatus = allTracked
            ? "completed"
            : hasMissing && !hasAssumedRestored
            ? "completed_with_missing_products"
            : "legacy_reconciled";

          const finalOrderError =
            finalOrderStatus === "completed_with_missing_products"
              ? "Historical legacy cancelled order references deleted/missing product(s); no inventory automatically added."
              : "";

          await Order.updateOne(
            { _id: order._id },
            {
              $set: {
                stockRestorationStatus: finalOrderStatus,
                stockRestorationError: finalOrderError,
                stockRestorationLastCompletedAt: new Date(),
              },
            },
            { session }
          );
        }

        didReconcileOrder = true;
      });

      if (didRestoreOrder) report.restoredOrdersCount++;
      if (didReconcileOrder) report.reconciledOrdersCount++;
    } finally {
      await session.endSession();
    }
  }

  return report;
};

// @desc    Farmer updates item-level fulfillment status ONLY for their own items in an order
// @route   PUT /api/orders/:id/fulfillment
// @access  Private (Farmer only)
export const fulfillFarmerOrderItems = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    // 1. Strict payload allowlisting against client tampering
    const receivedKeys = Object.keys(req.body || {});
    const tamperedFields = receivedKeys.filter((k) => FORBIDDEN_FULFILLMENT_FIELDS.includes(k));
    if (tamperedFields.length > 0) {
      return res.status(400).json({
        message: `Forbidden payload field(s): ${tamperedFields.join(", ")}. Only fulfillmentStatus and optional itemId are accepted.`,
      });
    }

    const { fulfillmentStatus, itemId } = req.body || {};
    if (!fulfillmentStatus || !Object.hasOwn(REQUIRED_PREV_ITEM_STATUS, fulfillmentStatus)) {
      return res.status(400).json({
        message: "Invalid fulfillmentStatus. Allowed targets: processing, shipped, delivered.",
      });
    }

    if (itemId !== undefined && itemId !== null && !mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: "Invalid itemId format." });
    }

    // 2. Inspect raw document (.lean() exposes unhydrated legacy item fields safely)
    const order = await Order.findById(req.params.id)
      .populate("buyer", "name phone")
      .populate("items.product", "name category images image price unit seller")
      .lean();

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const myProducts = await Product.find({ seller: req.user._id }).select("_id").lean();
    const myProductIds = myProducts.map((p) => p._id);

    const ownedItems = (order.items || []).filter((item) =>
      isItemOwnedByFarmerServer(item, req.user._id, myProductIds)
    );

    if (ownedItems.length === 0) {
      return res.status(403).json({
        message: "Forbidden: You are not authorized to fulfill items in this order.",
      });
    }

    // 3. Payment & order cancellation eligibility gates
    if (order.status === "cancelled") {
      return res.status(400).json({ message: "Cannot fulfill a cancelled order." });
    }

    if (order.paymentStatus === "failed" || order.paymentStatus === "refunded") {
      return res.status(400).json({
        message: `Cannot fulfill order with "${order.paymentStatus}" payment status.`,
      });
    }

    const method = (order.paymentMethod || "COD").toUpperCase();
    const isCOD = method === "COD";
    if (!isCOD && order.paymentStatus !== "completed") {
      return res.status(400).json({
        message: "Cannot start fulfillment on unpaid prepaid order. Payment must be completed first.",
      });
    }

    // 4. Target item selection (explicit itemId OR all active owned items) & transition check
    const requiredPrev = REQUIRED_PREV_ITEM_STATUS[fulfillmentStatus];
    let targetItems = [];

    if (itemId) {
      const requestedItem = (order.items || []).find(
        (it) => it._id && it._id.toString() === itemId.toString()
      );
      if (!requestedItem) {
        return res.status(404).json({ message: "Order item not found." });
      }
      if (!isItemOwnedByFarmerServer(requestedItem, req.user._id, myProductIds)) {
        return res.status(403).json({
          message: "Forbidden: You are not authorized to fulfill this order item.",
        });
      }
      const effStatus = getEffectiveItemStatus(requestedItem, order.status);
      if (effStatus === "cancelled") {
        return res.status(400).json({ message: "Cannot fulfill a cancelled item." });
      }
      if (effStatus !== requiredPrev) {
        return res.status(400).json({
          message: `Invalid status transition from "${effStatus}" to "${fulfillmentStatus}". Required progression: pending -> processing -> shipped -> delivered.`,
        });
      }
      targetItems = [requestedItem];
    } else {
      const activeOwnedItems = ownedItems.filter(
        (it) => getEffectiveItemStatus(it, order.status) !== "cancelled"
      );
      if (activeOwnedItems.length === 0) {
        return res.status(400).json({ message: "Cannot fulfill cancelled items." });
      }

      const distinctStates = [
        ...new Set(activeOwnedItems.map((it) => getEffectiveItemStatus(it, order.status))),
      ];
      if (distinctStates.length > 1) {
        return res.status(400).json({
          message: `Owned items are in different fulfillment states (${distinctStates.join(", ")}). Please specify itemId to update an individual item.`,
        });
      }

      if (distinctStates[0] !== requiredPrev) {
        return res.status(400).json({
          message: `Invalid status transition from "${distinctStates[0]}" to "${fulfillmentStatus}". Required progression: pending -> processing -> shipped -> delivered.`,
        });
      }
      targetItems = activeOwnedItems;
    }

    // 5. Single atomic pipeline update: updates ONLY targetIds, materializes legacy sibling statuses,
    //    and recomputes aggregate Order.status inside ONE linearizable MongoDB write (no split-write window!).
    const targetIds = targetItems.map((it) => it._id);
    const legacyDefaultStatus = normalizeLegacyItemStatus(order.status);

    const ownedPrevCondition =
      legacyDefaultStatus === requiredPrev
        ? {
            $or: [
              { fulfillmentStatus: requiredPrev },
              { fulfillmentStatus: { $exists: false } },
              { fulfillmentStatus: null },
            ],
          }
        : { fulfillmentStatus: requiredPrev };

    const atomicFilter = {
      _id: order._id,
      status: { $ne: "cancelled" },
      paymentStatus: isCOD ? { $nin: ["failed", "refunded"] } : "completed",
      $and: [
        {
          items: {
            $elemMatch: {
              _id: { $in: targetIds },
              ...ownedPrevCondition,
            },
          },
        },
        {
          items: {
            $not: {
              $elemMatch: {
                _id: { $in: targetIds },
                fulfillmentStatus: { $exists: true, $nin: [requiredPrev, null] },
              },
            },
          },
        },
      ],
    };

    const finalDoc = await Order.findOneAndUpdate(
      atomicFilter,
      [
        {
          $set: {
            items: {
              $map: {
                input: "$items",
                as: "it",
                in: {
                  $cond: [
                    { $in: ["$$it._id", targetIds] },
                    { $mergeObjects: ["$$it", { fulfillmentStatus }] },
                    {
                      $cond: [
                        { $eq: [{ $ifNull: ["$$it.fulfillmentStatus", null] }, null] },
                        {
                          $mergeObjects: [
                            "$$it",
                            {
                              fulfillmentStatus: {
                                $cond: [
                                  { $eq: ["$status", "completed"] },
                                  "delivered",
                                  { $ifNull: ["$status", "pending"] },
                                ],
                              },
                            },
                          ],
                        },
                        "$$it",
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
        ...buildAggregateStatusPipelineStages(),
      ],
      { new: true, updatePipeline: true }
    )
      .populate("buyer", "name phone")
      .populate("items.product", "name category images image price unit seller")
      .lean();

    if (!finalDoc) {
      return res.status(409).json({
        message: `Concurrent update conflict: target item(s) are no longer in "${requiredPrev}" state. Please refresh.`,
      });
    }

    // 6. Broadcast Socket.io update to admin, buyer, and updating farmer only
    const io = req.app.get("io");
    if (io) {
      const statusPayload = {
        orderId: finalDoc._id,
        trackingId: finalDoc.trackingId,
        status: finalDoc.status,
        paymentStatus: finalDoc.paymentStatus,
      };
      io.to("admin_room").emit("order_status_updated", statusPayload);
      if (finalDoc.buyer?._id || finalDoc.buyer) {
        io.to(`user_${(finalDoc.buyer._id || finalDoc.buyer).toString()}`).emit(
          "order_status_updated",
          statusPayload
        );
      }
      io.to(`user_${req.user._id.toString()}`).emit("order_status_updated", statusPayload);
    }

    return res.json(toFarmerOrderProjection(finalDoc, req.user._id, myProductIds));
  } catch (error) {
    console.error("Fulfill Farmer Order Error:", error);
    res
      .status(error.statusCode || 500)
      .json({ message: error.message || "Failed to update fulfillment status" });
  }
};

// @desc    Update order status (Admin / Single-seller order-level lifecycle per SEC-05)
// @route   PUT /api/orders/:id/status
// @access  Private (Farmer [single-seller] / Admin)
export const updateOrderStatus = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    const { status, paymentStatus } = req.body;
    const validStatuses = ["pending", "processing", "shipped", "delivered", "completed", "cancelled"];

    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ message: `Invalid status. Must be one of: ${validStatuses.join(", ")}` });
    }

    const order = await Order.findById(req.params.id).populate("items.product", "seller");
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    // SEC-05: Enforce ownership - Farmer can only update orders where they own all items.
    // Admin authorization remains separate.
    if (req.user.role !== "admin") {
      const isSellerOfAny = order.items.some((item) =>
        isItemOwnedByFarmerServer(item, req.user._id)
      );

      if (!isSellerOfAny) {
        return res.status(403).json({
          message: "Forbidden: You are not authorized to update an order containing produce you do not sell."
        });
      }

      const isSellerOfAll = order.items.every((item) =>
        isItemOwnedByFarmerServer(item, req.user._id)
      );

      if (!isSellerOfAll) {
        return res.status(403).json({
          message: "Forbidden: This order contains items from multiple sellers. Only an administrator can update multi-seller orders."
        });
      }
    }

    // Cancellation safety: never cancel or restore stock if any item has shipped or delivered
    if (status === "cancelled") {
      if (order.status === "cancelled") {
        return res.status(400).json({ message: "Order is already cancelled." });
      }
      const hasShippedOrDelivered = order.items.some((item) => {
        const eff = getEffectiveItemStatus(item, order.status);
        return eff === "shipped" || eff === "delivered";
      });
      if (hasShippedOrDelivered) {
        return res.status(400).json({
          message: "Cannot cancel order because one or more items have already been shipped or delivered."
        });
      }

      const cancelledDoc = await executeCrashSafeCancellation(order.toObject(), { $ne: "cancelled" });

      const io = req.app.get("io");
      if (io) {
        const statusPayload = {
          orderId: cancelledDoc._id,
          trackingId: cancelledDoc.trackingId,
          status: cancelledDoc.status,
          paymentStatus: cancelledDoc.paymentStatus
        };
        io.to("admin_room").emit("order_status_updated", statusPayload);
        if (cancelledDoc.buyer) {
          io.to(`user_${cancelledDoc.buyer.toString()}`).emit("order_status_updated", statusPayload);
        }
        const sellerIds = [...new Set(cancelledDoc.items.map((it) => it.seller?.toString()).filter(Boolean))];
        for (const sellerId of sellerIds) {
          io.to(`user_${sellerId}`).emit("order_status_updated", statusPayload);
        }
      }

      return res.json(cancelledDoc);
    }

    if (status) {
      order.status = status;
      const syncedItemStatus = normalizeLegacyItemStatus(status);
      order.items.forEach((it) => {
        if (it.fulfillmentStatus !== "cancelled") {
          it.fulfillmentStatus = syncedItemStatus;
        }
      });
    }
    if (paymentStatus && req.user.role === "admin") {
      order.paymentStatus = paymentStatus;
    }

    const updatedOrder = await order.save();

    // Broadcast socket update targeted to Admin, Buyer, and Sellers (SEC-04)
    const io = req.app.get("io");
    if (io) {
      const statusPayload = {
        orderId: updatedOrder._id,
        trackingId: updatedOrder.trackingId,
        status: updatedOrder.status,
        paymentStatus: updatedOrder.paymentStatus
      };

      io.to("admin_room").emit("order_status_updated", statusPayload);
      if (updatedOrder.buyer) {
        io.to(`user_${updatedOrder.buyer.toString()}`).emit("order_status_updated", statusPayload);
      }
      const sellerIds = [...new Set(updatedOrder.items.map((it) => it.seller?.toString()).filter(Boolean))];
      for (const sellerId of sellerIds) {
        io.to(`user_${sellerId}`).emit("order_status_updated", statusPayload);
      }
    }

    res.json(updatedOrder);
  } catch (error) {
    console.error("Update Order Status Error:", error);
    const status = error.statusCode || 500;
    const message =
      status >= 500 && !error.publicMessage
        ? sanitizeRestorationError(error)
        : error.message || "Failed to update order status";
    res
      .status(status)
      .json({ ...(error.code ? { code: error.code } : {}), message });
  }
};

// @desc    Cancel order by buyer
// @route   PUT /api/orders/:id/cancel
// @access  Private (Consumer / Admin)
export const cancelMyOrder = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    const order = await Order.findById(req.params.id).lean();
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    // Verify ownership
    if (order.buyer?.toString() !== req.user._id.toString() && req.user.role !== "admin") {
      return res.status(403).json({ message: "Not authorized to cancel this order" });
    }

    if (order.status === "cancelled") {
      return res.status(400).json({ message: "Order is already cancelled." });
    }

    const hasShippedOrDeliveredItem = (order.items || []).some((item) => {
      const eff = getEffectiveItemStatus(item, order.status);
      return eff === "shipped" || eff === "delivered";
    });

    if (hasShippedOrDeliveredItem || (order.status !== "pending" && order.status !== "processing")) {
      return res.status(400).json({
        message: hasShippedOrDeliveredItem
          ? "Order cannot be cancelled because one or more items have already been shipped or delivered."
          : `Order cannot be cancelled in "${order.status}" status. Please contact support.`
      });
    }

    const savedOrder = await executeCrashSafeCancellation(order, {
      $in: ["pending", "processing"],
    });

    const io = req.app.get("io");
    if (io) {
      const statusPayload = {
        orderId: savedOrder._id,
        trackingId: savedOrder.trackingId,
        status: savedOrder.status
      };
      io.to("admin_room").emit("order_status_updated", statusPayload);
      if (savedOrder.buyer) {
        io.to(`user_${savedOrder.buyer.toString()}`).emit("order_status_updated", statusPayload);
      }
      const sellerIds = [...new Set(savedOrder.items.map((it) => it.seller?.toString()).filter(Boolean))];
      for (const sellerId of sellerIds) {
        io.to(`user_${sellerId}`).emit("order_status_updated", statusPayload);
      }
    }

    res.json({
      message:
        savedOrder.stockRestorationStatus === "completed_with_missing_products"
          ? "Order cancelled; inventory restoration completed partially because one or more products no longer exist."
          : "Order cancelled successfully",
      order: savedOrder,
    });
  } catch (error) {
    console.error("Cancel Order Error:", error);
    const status = error.statusCode || 500;
    const message =
      status >= 500 && !error.publicMessage
        ? sanitizeRestorationError(error)
        : error.message || "Failed to cancel order";
    res
      .status(status)
      .json({ ...(error.code ? { code: error.code } : {}), message });
  }
};

// @desc    Recover incomplete stock restoration for a cancelled order (Admin retry endpoint)
// @route   POST /api/orders/:id/recover-restoration
// @access  Private (Admin)
export const adminRecoverOrderRestoration = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    const result = await recoverOrderStockRestoration(req.params.id);
    if (!result.recovered && result.reason === "not_cancelled") {
      return res.status(400).json({
        message: "Order is not cancelled; stock restoration recovery is not applicable.",
      });
    }
    if (!result.recovered && result.reason === "already_claimed") {
      return res.status(409).json({
        code: "RECOVERY_IN_PROGRESS",
        message: "Order stock restoration is currently being processed by another recovery worker.",
        order: result.order,
      });
    }

    const hasMissingProducts =
      result.order?.stockRestorationStatus === "completed_with_missing_products" ||
      (result.missingProductCount || 0) > 0;

    res.json({
      message: hasMissingProducts
        ? "Order stock restoration finished partially; one or more referenced products no longer exist."
        : "Order stock restoration verified/recovered successfully",
      partialMissingProducts: hasMissingProducts,
      restoredCount: result.restoredCount,
      missingProductCount: result.missingProductCount || 0,
      order: result.order,
    });
  } catch (error) {
    console.error("Recover Order Stock Restoration Error:", error);
    const status = error.statusCode || 500;
    const message =
      status >= 500 && !error.publicMessage
        ? sanitizeRestorationError(error)
        : error.message || "Failed to recover stock restoration";
    res
      .status(status)
      .json({ ...(error.code ? { code: error.code } : {}), message });
  }
};

// @desc    Get all platform orders
// @route   GET /api/orders
// @access  Private (Admin)
export const getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find()
      .populate("buyer", "name email phone")
      .populate("items.product", "name category price unit")
      .sort({ createdAt: -1 });

    res.json(orders);
  } catch (error) {
    console.error("Get All Orders Error:", error);
    res.status(500).json({ message: error.message || "Failed to fetch orders" });
  }
};

// @desc    Confirm payment for an order (Explicit Development Mock Gateway Mode / Webhook)
// @route   POST /api/orders/:id/confirm-payment
// @access  Private (Consumer / Admin)
const ALLOWED_ONLINE_PAYMENT_METHODS = [
  "UPI",
  "CARDS",
  "CARD",
  "CREDIT CARD",
  "DEBIT CARD",
  "NETBANKING",
  "NET BANKING",
];
const ALLOWED_CONFIRM_ORDER_STATUSES = ["pending", "processing"];

const validateConfirmPaymentEligibility = (order, user) => {
  if (!order) {
    return { status: 404, message: "Order not found" };
  }
  if (order.buyer?.toString() !== user._id.toString() && user.role !== "admin") {
    return { status: 403, message: "Not authorized to confirm payment for this order" };
  }

  const normalizedMethod = String(order.paymentMethod || "").trim().toUpperCase();
  if (normalizedMethod === "COD") {
    return {
      status: 400,
      message: "Cash on Delivery orders cannot be confirmed via the online payment endpoint.",
    };
  }
  if (!ALLOWED_ONLINE_PAYMENT_METHODS.includes(normalizedMethod)) {
    return {
      status: 400,
      message: "Unsupported or missing online payment method for payment confirmation.",
    };
  }

  if (order.status === "cancelled") {
    return { status: 400, message: "Cannot confirm payment for a cancelled order." };
  }
  if (
    order.stockRestorationStatus &&
    order.stockRestorationStatus !== "not_needed"
  ) {
    return {
      status: 400,
      message: "Cannot confirm payment while cancellation or stock restoration is active.",
    };
  }
  if (!ALLOWED_CONFIRM_ORDER_STATUSES.includes(order.status)) {
    return {
      status: 400,
      message: `Cannot confirm payment when order status is "${order.status}".`,
    };
  }

  if (order.paymentStatus === "completed") {
    return { status: 400, message: "Payment is already marked as completed" };
  }
  if (order.paymentStatus !== "pending") {
    return {
      status: 400,
      message: `Cannot confirm payment when payment status is "${order.paymentStatus}".`,
    };
  }

  return null;
};

export const confirmPayment = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID format" });
    }

    const SERVER_MOCK_GATEWAY = "MOCK_PAYMENT_GATEWAY";
    const SERVER_MOCK_MODE = "DEVELOPMENT_MOCK_SANDBOX";
    const { transactionId } = req.body || {};

    const existingOrder = await Order.findById(req.params.id).lean();
    const validationError = validateConfirmPaymentEligibility(existingOrder, req.user);
    if (validationError) {
      return res.status(validationError.status).json({ message: validationError.message });
    }

    const atomicFilter = {
      _id: existingOrder._id,
      ...(req.user.role === "admin" ? {} : { buyer: req.user._id }),
      status: { $in: ALLOWED_CONFIRM_ORDER_STATUSES },
      paymentStatus: "pending",
      $and: [
        {
          $expr: {
            $in: [
              { $toUpper: { $trim: { input: { $ifNull: ["$paymentMethod", ""] } } } },
              ALLOWED_ONLINE_PAYMENT_METHODS,
            ],
          },
        },
        {
          $or: [
            { stockRestorationStatus: "not_needed" },
            { stockRestorationStatus: { $exists: false } },
            { stockRestorationStatus: null },
          ],
        },
      ],
    };

    const atomicUpdatePipeline = [
      {
        $set: {
          paymentStatus: "completed",
          paymentGateway: SERVER_MOCK_GATEWAY,
          isSimulatedPayment: true,
          status: {
            $cond: [{ $eq: ["$status", "pending"] }, "processing", "$status"],
          },
          items: {
            $map: {
              input: { $ifNull: ["$items", []] },
              as: "it",
              in: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$status", "pending"] },
                      {
                        $in: [
                          { $ifNull: ["$$it.fulfillmentStatus", null] },
                          [null, "pending"],
                        ],
                      },
                    ],
                  },
                  { $mergeObjects: ["$$it", { fulfillmentStatus: "processing" }] },
                  "$$it",
                ],
              },
            },
          },
          updatedAt: "$$NOW",
          __v: { $add: [{ $ifNull: ["$__v", 0] }, 1] },
        },
      },
    ];

    const savedOrder = await Order.findOneAndUpdate(
      atomicFilter,
      atomicUpdatePipeline,
      { new: true, updatePipeline: true }
    );

    if (!savedOrder) {
      const latestOrder = await Order.findById(existingOrder._id).lean();
      const conflictErr = validateConfirmPaymentEligibility(latestOrder, req.user);
      return res.status(conflictErr?.status || 409).json({
        message:
          conflictErr?.message ||
          "Order state or payment status changed concurrently. Please refresh.",
      });
    }

    // Broadcast targeted update
    const io = req.app.get("io");
    if (io) {
      const payload = {
        orderId: savedOrder._id,
        trackingId: savedOrder.trackingId,
        paymentStatus: savedOrder.paymentStatus,
        status: savedOrder.status
      };
      io.to("admin_room").emit("order_status_updated", payload);
      io.to(`user_${savedOrder.buyer.toString()}`).emit("order_status_updated", payload);
      const sellerIds = [...new Set(savedOrder.items.map((it) => it.seller?.toString()).filter(Boolean))];
      for (const sellerId of sellerIds) {
        io.to(`user_${sellerId}`).emit("order_status_updated", payload);
      }
    }

    res.json({
      message: "Payment confirmed successfully",
      mode: SERVER_MOCK_MODE,
      note: "Explicit development sandbox mode. For production, connect Razorpay/Stripe webhooks with cryptographic HMAC signature verification.",
      order: savedOrder,
      transactionId: transactionId || `TXN-MOCK-${Date.now()}`,
      gateway: SERVER_MOCK_GATEWAY
    });
  } catch (error) {
    console.error("Confirm Payment Error:", error);
    res.status(500).json({ message: error.message || "Failed to confirm payment" });
  }
};
