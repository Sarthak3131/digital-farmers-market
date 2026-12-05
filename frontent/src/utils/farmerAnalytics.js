/**
 * farmerAnalytics.js
 * Authoritative client-side calculation utility for TerraFresh Farmer Portal.
 * Enforces strict revenue semantics:
 * - Computes farmer revenue strictly from line items belonging to the authenticated farmer.
 * - Excludes other sellers' produce in multi-seller orders.
 * - Excludes order-level delivery fees, taxes, and platform fees.
 * - Excludes cancelled and failed orders from earned/pending revenue.
 * - Generates authentic 7-day rolling revenue trends without fabricated numbers or floors.
 */

/**
 * Checks whether an order item belongs to the given farmer.
 * Matches by item.seller (direct snapshot), item.product.seller, or product ID list.
 *
 * @param {object} item - Order item object
 * @param {string|object} farmerId - Authenticated farmer ID
 * @param {Array<string|object>} farmerProductIds - Optional list of farmer's owned product IDs
 * @returns {boolean}
 */
export function isItemOwnedByFarmer(item, farmerId, farmerProductIds = []) {
  if (!item) return false;

  const targetIdStr = farmerId?._id ? farmerId._id.toString() : farmerId?.toString();
  if (!targetIdStr) return false;

  // 1. Direct item.seller snapshot match (standard Order schema)
  const itemSellerId = item.seller?._id ? item.seller._id.toString() : item.seller?.toString();
  if (itemSellerId) {
    return itemSellerId === targetIdStr;
  }

  // 2. Populated item.product.seller match (legacy seeded orders missing item.seller)
  const productSellerId = item.product?.seller?._id
    ? item.product.seller._id.toString()
    : item.product?.seller?.toString();
  if (productSellerId) {
    return productSellerId === targetIdStr;
  }

  // 3. Fallback: Check if item.product is in the farmer's known product IDs (only when seller fields are absent)
  if (Array.isArray(farmerProductIds) && farmerProductIds.length > 0) {
    const prodId = item.product?._id ? item.product._id.toString() : item.product?.toString();
    if (prodId && farmerProductIds.some((pid) => pid && (pid._id ? pid._id.toString() : pid.toString()) === prodId)) {
      return true;
    }
  }

  return false;
}

/**
 * Filters order items belonging strictly to the specified farmer.
 *
 * @param {object} order - Order object
 * @param {string|object} farmerId - Authenticated farmer ID
 * @param {Array<string|object>} farmerProductIds - Optional list of farmer's owned product IDs
 * @returns {Array} List of matching items
 */
export function getFarmerOrderItems(order, farmerId, farmerProductIds = []) {
  if (!order || !Array.isArray(order.items)) return [];
  return order.items.filter((item) => isItemOwnedByFarmer(item, farmerId, farmerProductIds));
}

const VALID_FULFILLMENT_STATUSES = ["pending", "processing", "shipped", "delivered", "cancelled"];

/**
 * Resolves the effective item fulfillment status, falling back safely to parent order.status
 * for legacy items that predate item-level fulfillment tracking.
 *
 * @param {object} item
 * @param {string} orderStatus
 * @returns {string}
 */
export function getEffectiveAnalyticsItemStatus(item, orderStatus) {
  if (item?.fulfillmentStatus && VALID_FULFILLMENT_STATUSES.includes(item.fulfillmentStatus)) {
    return item.fulfillmentStatus;
  }
  if (!orderStatus) return "pending";
  if (orderStatus === "completed") return "delivered";
  if (VALID_FULFILLMENT_STATUSES.includes(orderStatus)) return orderStatus;
  return "pending";
}

/**
 * Derives the farmer's own aggregate fulfillment status from ONLY their owned items in an order.
 *
 * @param {object} order
 * @param {string|object} farmerId
 * @param {Array<string|object>} farmerProductIds
 * @returns {string}
 */
export function getFarmerFulfillmentStatus(order, farmerId, farmerProductIds = []) {
  const farmerItems = getFarmerOrderItems(order, farmerId, farmerProductIds);
  if (farmerItems.length === 0) {
    return order?.farmerStatus || (order?.status === "completed" ? "delivered" : order?.status) || "pending";
  }

  const statuses = farmerItems.map((it) => getEffectiveAnalyticsItemStatus(it, order?.status));
  const active = statuses.filter((st) => st !== "cancelled");

  if (active.length === 0) return "cancelled";
  if (active.every((st) => st === "delivered")) return "delivered";
  if (active.some((st) => st === "shipped" || st === "delivered")) return "shipped";
  if (active.some((st) => st === "processing")) return "processing";
  return "pending";
}

/**
 * Extracts and sums item-level revenue for active items belonging to the farmer in an order.
 * Excludes cancelled line items so partial cancellations do not inflate revenue.
 * Formula: sum(item.price * item.quantity)
 *
 * @param {object} order - Order object
 * @param {string|object} farmerId - Authenticated farmer ID
 * @param {Array<string|object>} farmerProductIds - Optional list of farmer's owned product IDs
 * @returns {number}
 */
export function getFarmerOrderRevenue(order, farmerId, farmerProductIds = []) {
  const items = getFarmerOrderItems(order, farmerId, farmerProductIds);
  return items.reduce((sum, item) => {
    if (item?.fulfillmentStatus === "cancelled") return sum;
    const price = Number(item.price) || 0;
    const qty = Number(item.quantity) || 0;
    return sum + price * qty;
  }, 0);
}

/**
 * Determines whether an order is eligible for earned/pending revenue.
 * - Cancelled orders are strictly excluded (inventory restored).
 * - Failed and refunded payments are strictly excluded (no revenue realized/retained).
 * - Unpaid prepaid orders (Card / UPI with pending payment) are excluded (unconfirmed checkout).
 * - COD orders with pending payment are accepted (cash collection expected at delivery).
 *
 * @param {object} order - Order object
 * @returns {boolean}
 */
export function isOrderRevenueEligible(order) {
  if (!order) return false;

  // 1. Exclude cancelled orders
  if (order.status === "cancelled") return false;

  // 2. Exclude failed and refunded payments
  if (order.paymentStatus === "failed" || order.paymentStatus === "refunded") return false;

  // 3. Exclude unpaid prepaid orders (Card/UPI without completed payment confirmation)
  const method = (order.paymentMethod || "COD").toUpperCase();
  const isCOD = method === "COD";
  if (!isCOD && order.paymentStatus !== "completed") {
    return false;
  }

  return true;
}

/**
 * Computes aggregated farmer metrics from an array of orders.
 *
 * @param {Array<object>} orders - List of raw farmer orders
 * @param {string|object} farmerId - Authenticated farmer ID
 * @param {Array<string|object>} farmerProductIds - List of farmer's product IDs
 * @returns {object} Aggregated metrics
 */
export function computeFarmerMetrics(orders = [], farmerId, farmerProductIds = []) {
  if (!Array.isArray(orders) || !farmerId) {
    return {
      totalFarmerOrders: 0,
      activeFulfillmentCount: 0,
      deliveredOrdersCount: 0,
      grossRevenue: 0,
      settledRevenue: 0,
      pendingRevenue: 0,
      ordersWithFarmerItems: [],
    };
  }

  // Filter orders containing at least one item from this farmer
  const ordersWithFarmerItems = orders.filter(
    (order) => getFarmerOrderItems(order, farmerId, farmerProductIds).length > 0
  );

  let settledRevenue = 0;
  let pendingRevenue = 0;
  let activeFulfillmentCount = 0;
  let deliveredOrdersCount = 0;

  for (const order of ordersWithFarmerItems) {
    if (!isOrderRevenueEligible(order)) continue;

    const farmerItems = getFarmerOrderItems(order, farmerId, farmerProductIds);
    const isPaid = order.paymentStatus === "completed";

    for (const item of farmerItems) {
      const itemStatus = getEffectiveAnalyticsItemStatus(item, order.status);
      if (itemStatus === "cancelled") continue;

      const lineRev = (Number(item.price) || 0) * (Number(item.quantity) || 0);
      if (itemStatus === "delivered" && isPaid) {
        settledRevenue += lineRev;
      } else if (
        itemStatus === "delivered" ||
        itemStatus === "pending" ||
        itemStatus === "processing" ||
        itemStatus === "shipped"
      ) {
        pendingRevenue += lineRev;
      }
    }

    const farmerStatus = getFarmerFulfillmentStatus(order, farmerId, farmerProductIds);
    if (farmerStatus === "delivered" && isPaid) {
      deliveredOrdersCount++;
    } else if (
      farmerStatus === "pending" ||
      farmerStatus === "processing" ||
      farmerStatus === "shipped"
    ) {
      activeFulfillmentCount++;
    }
  }

  const grossRevenue = settledRevenue + pendingRevenue;

  return {
    totalFarmerOrders: ordersWithFarmerItems.length,
    activeFulfillmentCount,
    deliveredOrdersCount,
    grossRevenue,
    settledRevenue,
    pendingRevenue,
    ordersWithFarmerItems,
  };
}

/**
 * Generates an authentic 7-day rolling revenue trend for the weekly chart.
 * Uses local calendar dates to avoid timezone shift errors.
 * Includes all 7 days with genuine zero-revenue days where applicable.
 *
 * @param {Array<object>} orders - List of raw farmer orders
 * @param {string|object} farmerId - Authenticated farmer ID
 * @param {Array<string|object>} farmerProductIds - List of farmer's product IDs
 * @param {Date|string} referenceDate - Reference date (defaults to now)
 * @returns {Array<object>} 7-day array [{ name, dateLabel, revenue }]
 */
export function computeWeeklyRevenueTrend(
  orders = [],
  farmerId,
  farmerProductIds = [],
  referenceDate = new Date()
) {
  const days = [];
  const ref = new Date(referenceDate);

  // Build 7 calendar days up to reference date
  for (let i = 6; i >= 0; i--) {
    const d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - i);
    days.push({
      year: d.getFullYear(),
      month: d.getMonth(),
      date: d.getDate(),
      name: d.toLocaleDateString("en-US", { weekday: "short" }),
      dateLabel: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      revenue: 0,
    });
  }

  if (!Array.isArray(orders) || !farmerId) {
    return days.map(({ name, dateLabel, revenue }) => ({ name, dateLabel, revenue }));
  }

  // Aggregate eligible orders by local calendar date
  for (const order of orders) {
    if (!isOrderRevenueEligible(order)) continue;
    if (!order.createdAt) continue;

    const orderDate = new Date(order.createdAt);
    if (isNaN(orderDate.getTime())) continue;

    const oYear = orderDate.getFullYear();
    const oMonth = orderDate.getMonth();
    const oDate = orderDate.getDate();

    const targetDay = days.find((d) => d.year === oYear && d.month === oMonth && d.date === oDate);
    if (targetDay) {
      const rev = getFarmerOrderRevenue(order, farmerId, farmerProductIds);
      targetDay.revenue += rev;
    }
  }

  return days.map(({ name, dateLabel, revenue }) => ({
    name,
    dateLabel,
    revenue: Math.round(revenue),
  }));
}

const extractPortfolioErrorMessage = (reason, fallback) =>
  reason?.response?.data?.message || reason?.message || fallback;

/**
 * Evaluates `Promise.allSettled()` outcomes for farmer products and orders so rejected requests
 * are surfaced visibly rather than masked as genuine zero inventory or ₹0 revenue.
 */
export function evaluatePortfolioFetchResults(prodsRes, ordsRes) {
  const productsOk =
    prodsRes?.status === "fulfilled" && Array.isArray(prodsRes.value);
  const ordersOk =
    ordsRes?.status === "fulfilled" && Array.isArray(ordsRes.value);

  const productsError = !productsOk
    ? prodsRes?.status === "rejected"
      ? extractPortfolioErrorMessage(
          prodsRes.reason,
          "Unable to load your produce inventory."
        )
      : "Unexpected inventory response received from server."
    : "";

  const ordersError = !ordersOk
    ? ordsRes?.status === "rejected"
      ? extractPortfolioErrorMessage(
          ordsRes.reason,
          "Unable to load your customer orders."
        )
      : "Unexpected orders response received from server."
    : "";

  if (!productsOk && !ordersOk) {
    return {
      status: "error",
      productsOk: false,
      ordersOk: false,
      products: null,
      orders: null,
      errorMessage:
        "Unable to synchronize live farm metrics. Please check your connection and retry.",
      productsError,
      ordersError,
    };
  }

  if (!productsOk || !ordersOk) {
    return {
      status: "partial",
      productsOk,
      ordersOk,
      products: productsOk ? prodsRes.value : null,
      orders: ordersOk ? ordsRes.value : null,
      errorMessage: !ordersOk
        ? `Order and revenue metrics could not be loaded (${ordersError}).`
        : `Inventory listing count could not be loaded (${productsError}).`,
      productsError,
      ordersError,
    };
  }

  return {
    status: "ok",
    productsOk: true,
    ordersOk: true,
    products: prodsRes.value,
    orders: ordsRes.value,
    errorMessage: "",
    productsError: "",
    ordersError: "",
  };
}

/**
 * Executes portfolio API requests via `Promise.allSettled` with stale-response suppression.
 */
export async function fetchFarmerPortfolioSnapshot({
  token,
  fetchProducts,
  fetchOrders,
  isStale = () => false,
}) {
  if (!token) {
    return {
      stale: false,
      status: "error",
      productsOk: false,
      ordersOk: false,
      products: null,
      orders: null,
      errorMessage: "Authentication session is missing. Please sign in again.",
      productsError: "Missing auth token",
      ordersError: "Missing auth token",
    };
  }

  const [prodsRes, ordsRes] = await Promise.allSettled([
    fetchProducts(token),
    fetchOrders(token),
  ]);

  if (isStale()) {
    return { stale: true };
  }

  return {
    stale: false,
    ...evaluatePortfolioFetchResults(prodsRes, ordsRes),
  };
}
