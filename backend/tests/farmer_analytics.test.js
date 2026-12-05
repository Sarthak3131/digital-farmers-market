import { test, describe } from "node:test";
import assert from "node:assert";
import {
  isItemOwnedByFarmer,
  getFarmerOrderItems,
  getFarmerOrderRevenue,
  isOrderRevenueEligible,
  computeFarmerMetrics,
  computeWeeklyRevenueTrend,
} from "../../frontent/src/utils/farmerAnalytics.js";

describe("PHASE 8C STEP 4D-B: Farmer Analytics & Authentic Revenue Engine", () => {
  const FARMER_A = "6b01ecca2d6ca341ae65b098";
  const FARMER_B = "6b01eccb2d6ca341ae65b09d";
  const PROD_A1 = "6b01ecca2d6ca341ae65b101";
  const PROD_A2 = "6b01ecca2d6ca341ae65b102";
  const PROD_B1 = "6b01eccb2d6ca341ae65b201";

  test("1. Single-farmer order computes exact item revenue (price * qty)", () => {
    const order = {
      _id: "ord-1",
      status: "delivered",
      paymentStatus: "completed",
      items: [
        { product: PROD_A1, seller: FARMER_A, name: "Roma Tomatoes", price: 40, quantity: 5 },
      ],
      subtotal: 200,
      deliveryFee: 40,
      tax: 10,
      platformFee: 5,
      totalAmount: 255,
    };

    const rev = getFarmerOrderRevenue(order, FARMER_A);
    assert.strictEqual(rev, 200, "Should compute 40 * 5 = 200");
  });

  test("2. Multi-farmer order isolates ONLY the authenticated farmer's produce", () => {
    const multiFarmerOrder = {
      _id: "ord-2",
      status: "processing",
      paymentStatus: "pending",
      items: [
        { product: PROD_A1, seller: FARMER_A, name: "Organic Mangoes", price: 150, quantity: 2 }, // 300
        { product: PROD_B1, seller: FARMER_B, name: "Wheat Grain", price: 60, quantity: 10 },    // 600
      ],
      subtotal: 900,
      deliveryFee: 0,
      tax: 45,
      platformFee: 15,
      totalAmount: 960,
    };

    const revA = getFarmerOrderRevenue(multiFarmerOrder, FARMER_A);
    const revB = getFarmerOrderRevenue(multiFarmerOrder, FARMER_B);

    assert.strictEqual(revA, 300, "Farmer A revenue must be 150 * 2 = 300");
    assert.strictEqual(revB, 600, "Farmer B revenue must be 60 * 10 = 600");
    assert.strictEqual(revA + revB, 900, "Combined farmer revenue equals item subtotal without fees");
  });

  test("3. Farmer with no orders returns 0 revenue and empty orders list", () => {
    const orders = [
      {
        _id: "ord-other",
        status: "delivered",
        items: [{ product: PROD_B1, seller: FARMER_B, name: "Barley", price: 50, quantity: 2 }],
      },
    ];

    const metrics = computeFarmerMetrics(orders, FARMER_A);
    assert.strictEqual(metrics.totalFarmerOrders, 0);
    assert.strictEqual(metrics.grossRevenue, 0);
    assert.strictEqual(metrics.settledRevenue, 0);
    assert.strictEqual(metrics.pendingRevenue, 0);
    assert.strictEqual(metrics.ordersWithFarmerItems.length, 0);
  });

  test("4. Order containing multiple products from the same farmer sums all lines", () => {
    const order = {
      _id: "ord-4",
      status: "delivered",
      paymentStatus: "completed",
      items: [
        { product: PROD_A1, seller: FARMER_A, name: "Apples", price: 120, quantity: 3 }, // 360
        { product: PROD_A2, seller: FARMER_A, name: "Spinach", price: 30, quantity: 4 },  // 120
      ],
      subtotal: 480,
      totalAmount: 510,
    };

    const rev = getFarmerOrderRevenue(order, FARMER_A);
    assert.strictEqual(rev, 480, "Expected 360 + 120 = 480");
  });

  test("5. Different quantities and decimal item prices are preserved", () => {
    const order = {
      _id: "ord-5",
      status: "delivered",
      items: [
        { product: PROD_A1, seller: FARMER_A, name: "Loose Ginger", price: 65.5, quantity: 2 },
      ],
    };

    const rev = getFarmerOrderRevenue(order, FARMER_A);
    assert.strictEqual(rev, 131, "Expected 65.5 * 2 = 131");
  });

  test("6. Delivery fee, tax, and platform fees are strictly excluded from revenue", () => {
    const order = {
      _id: "ord-6",
      status: "delivered",
      items: [
        { product: PROD_A1, seller: FARMER_A, name: "Potatoes", price: 25, quantity: 4 }, // 100
      ],
      subtotal: 100,
      deliveryFee: 40,
      tax: 5,
      platformFee: 10,
      totalAmount: 155,
    };

    const rev = getFarmerOrderRevenue(order, FARMER_A);
    assert.strictEqual(rev, 100, "Must be exactly 100; totalAmount 155 must not leak into revenue");
  });

  test("7. Cancelled, failed, and refunded orders are strictly excluded from earned/pending revenue", () => {
    const orders = [
      {
        _id: "ord-cancelled",
        status: "cancelled",
        paymentStatus: "pending",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 500, quantity: 1 }],
      },
      {
        _id: "ord-failed",
        status: "pending",
        paymentStatus: "failed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 400, quantity: 1 }],
      },
      {
        _id: "ord-refunded",
        status: "delivered",
        paymentStatus: "refunded",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 350, quantity: 1 }],
      },
      {
        _id: "ord-cancelled-refunded",
        status: "cancelled",
        paymentStatus: "refunded",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 300, quantity: 1 }],
      },
      {
        _id: "ord-valid",
        status: "delivered",
        paymentStatus: "completed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 200, quantity: 1 }],
      },
    ];

    const metrics = computeFarmerMetrics(orders, FARMER_A);
    assert.strictEqual(metrics.totalFarmerOrders, 5, "All 5 orders contain farmer items");
    assert.strictEqual(metrics.settledRevenue, 200, "Only valid delivered and paid order contributes to settled");
    assert.strictEqual(metrics.pendingRevenue, 0, "Cancelled, failed, and refunded orders do not contribute to pending");
    assert.strictEqual(metrics.grossRevenue, 200, "Gross revenue is 200");
  });

  test("8. Correctly differentiates settled revenue (delivered & paid) vs in-transit pending value", () => {
    const orders = [
      // Delivered AND paid -> Settled Earnings
      {
        _id: "ord-delivered-paid",
        status: "delivered",
        paymentStatus: "completed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 300, quantity: 1 }],
      },
      // Completed AND paid -> Settled Earnings
      {
        _id: "ord-completed-paid",
        status: "completed",
        paymentStatus: "completed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 200, quantity: 1 }],
      },
      // Shipped with COD pending payment -> Pending in-transit receivable
      {
        _id: "ord-shipped-cod",
        status: "shipped",
        paymentMethod: "COD",
        paymentStatus: "pending",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 150, quantity: 2 }], // 300
      },
      // Processing with online payment completed -> Confirmed in-transit receivable
      {
        _id: "ord-processing-paid",
        status: "processing",
        paymentMethod: "UPI",
        paymentStatus: "completed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 100, quantity: 1 }], // 100
      },
    ];

    const metrics = computeFarmerMetrics(orders, FARMER_A);
    assert.strictEqual(metrics.settledRevenue, 500, "300 + 200 = 500 settled");
    assert.strictEqual(metrics.pendingRevenue, 400, "300 + 100 = 400 pending");
    assert.strictEqual(metrics.grossRevenue, 900, "500 + 400 = 900 gross");
    assert.strictEqual(metrics.deliveredOrdersCount, 2, "2 orders delivered and paid");
    assert.strictEqual(metrics.activeFulfillmentCount, 2, "2 orders in active fulfillment");
  });

  test("8b. Delivered but unpaid order does NOT count as settled earnings", () => {
    const orders = [
      // Delivered order with pending cash reconciliation
      {
        _id: "ord-delivered-unpaid-cod",
        status: "delivered",
        paymentMethod: "COD",
        paymentStatus: "pending",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 350, quantity: 1 }],
      },
      // Delivered order with completed payment
      {
        _id: "ord-delivered-paid",
        status: "delivered",
        paymentStatus: "completed",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 450, quantity: 1 }],
      },
    ];

    const metrics = computeFarmerMetrics(orders, FARMER_A);
    assert.strictEqual(metrics.settledRevenue, 450, "Only paid delivered order is counted as settled earnings");
    assert.strictEqual(metrics.deliveredOrdersCount, 1, "Only 1 order is delivered and paid");
    assert.strictEqual(metrics.pendingRevenue, 350, "Delivered but unpaid COD remains in pending receivables");
    assert.strictEqual(metrics.grossRevenue, 800, "Gross is 450 + 350 = 800");
  });

  test("8c. Processing with pending payment handles COD vs unpaid prepaid correctly", () => {
    const codProcessing = {
      _id: "ord-proc-cod",
      status: "processing",
      paymentMethod: "COD",
      paymentStatus: "pending",
      items: [{ product: PROD_A1, seller: FARMER_A, price: 250, quantity: 1 }],
    };

    const upiUnpaidProcessing = {
      _id: "ord-proc-upi-unpaid",
      status: "processing",
      paymentMethod: "UPI",
      paymentStatus: "pending",
      items: [{ product: PROD_A1, seller: FARMER_A, price: 250, quantity: 1 }],
    };

    // COD processing is a valid in-transit receivable
    assert.strictEqual(isOrderRevenueEligible(codProcessing), true, "COD processing is eligible");
    const codMetrics = computeFarmerMetrics([codProcessing], FARMER_A);
    assert.strictEqual(codMetrics.pendingRevenue, 250, "COD processing is confirmed pending receivable");
    assert.strictEqual(codMetrics.activeFulfillmentCount, 1, "COD processing counts towards active fulfillment");

    // Unpaid prepaid (UPI/Card) processing is NOT a confirmed receivable
    assert.strictEqual(isOrderRevenueEligible(upiUnpaidProcessing), false, "Unpaid UPI processing is not eligible");
    const upiMetrics = computeFarmerMetrics([upiUnpaidProcessing], FARMER_A);
    assert.strictEqual(upiMetrics.pendingRevenue, 0, "Unpaid UPI processing does not count as receivable");
    assert.strictEqual(upiMetrics.activeFulfillmentCount, 0, "Unpaid UPI processing does not count as active fulfillment");
  });

  test("9. Seven-day grouping aggregates revenue into accurate local calendar dates", () => {
    const refDate = new Date("2026-11-29T12:00:00Z");

    const orders = [
      // Today (29 Nov)
      {
        _id: "ord-today",
        status: "delivered",
        createdAt: "2026-11-29T08:30:00Z",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 250, quantity: 2 }], // 500
      },
      // 2 days ago (27 Nov)
      {
        _id: "ord-2days",
        status: "shipped",
        createdAt: "2026-11-27T14:15:00Z",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 100, quantity: 3 }], // 300
      },
      // 10 days ago (outside 7-day window)
      {
        _id: "ord-old",
        status: "delivered",
        createdAt: "2026-11-19T10:00:00Z",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 800, quantity: 1 }], // 800
      },
    ];

    const trend = computeWeeklyRevenueTrend(orders, FARMER_A, [PROD_A1], refDate);
    assert.strictEqual(trend.length, 7, "Must contain exactly 7 days");

    // The last element is today (29 Nov)
    const todayEntry = trend[6];
    assert.strictEqual(todayEntry.revenue, 500, "Today revenue must be 500");

    // Two days ago is index 4 (27 Nov)
    const twoDaysAgoEntry = trend[4];
    assert.strictEqual(twoDaysAgoEntry.revenue, 300, "2 days ago revenue must be 300");

    // All other days should be zero (no fake multipliers or floors!)
    const zeroDays = trend.filter((d, idx) => idx !== 4 && idx !== 6);
    assert.strictEqual(zeroDays.length, 5);
    for (const d of zeroDays) {
      assert.strictEqual(d.revenue, 0, `Day ${d.name} (${d.dateLabel}) must have 0 revenue`);
    }
  });

  test("10. Missing or invalid timestamps are safely skipped without throwing", () => {
    const orders = [
      {
        _id: "ord-no-date",
        status: "delivered",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 100, quantity: 1 }],
      },
      {
        _id: "ord-bad-date",
        status: "delivered",
        createdAt: "not-a-valid-date-string",
        items: [{ product: PROD_A1, seller: FARMER_A, price: 100, quantity: 1 }],
      },
    ];

    assert.doesNotThrow(() => {
      const trend = computeWeeklyRevenueTrend(orders, FARMER_A);
      assert.strictEqual(trend.length, 7);
    });
  });

  test("11. Historical item price snapshot is used, not modified current catalog price", () => {
    // Current catalog price might be 999, but item snapshot price is 50
    const order = {
      _id: "ord-11",
      status: "delivered",
      items: [
        {
          product: { _id: PROD_A1, price: 999 }, // Current price on product doc
          seller: FARMER_A,
          price: 50, // Snapshot price stored on item
          quantity: 2,
        },
      ],
    };

    const rev = getFarmerOrderRevenue(order, FARMER_A);
    assert.strictEqual(rev, 100, "Must use item.price snapshot (50 * 2 = 100), not current product.price (999)");
  });

  test("12. Zero-value revenue handled cleanly across all calculation functions", () => {
    const emptyMetrics = computeFarmerMetrics([], FARMER_A);
    assert.strictEqual(emptyMetrics.grossRevenue, 0);
    assert.strictEqual(emptyMetrics.settledRevenue, 0);
    assert.strictEqual(emptyMetrics.pendingRevenue, 0);

    const emptyTrend = computeWeeklyRevenueTrend([], FARMER_A);
    assert.strictEqual(emptyTrend.length, 7);
    assert.ok(emptyTrend.every((d) => d.revenue === 0), "All 7 days must be 0 for empty orders");
  });
});
