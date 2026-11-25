/**
 * Shared Pricing Utility for TerraFresh
 * Enforces unified pricing contracts across Cart, Checkout, and Backend interfaces.
 * 
 * Rules:
 * - GST Tax: 5%
 * - Standard Delivery Fee: ₹40
 * - Free Delivery Threshold: ₹500 (Free delivery applies when subtotal >= ₹500)
 */

export const PRICING_RULES = {
  TAX_RATE: 0.05,
  STANDARD_DELIVERY_FEE: 40,
  FREE_DELIVERY_THRESHOLD: 500,
};

/**
 * Rounds a number accurately to 2 decimal places.
 * @param {number} num
 * @returns {number}
 */
export const round2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;

/**
 * Calculates complete order pricing breakdown from subtotal.
 * @param {number} subtotal
 * @returns {{
 *   subtotal: number,
 *   subtotalFormatted: string,
 *   tax: number,
 *   taxFormatted: string,
 *   deliveryFee: number,
 *   deliveryFeeFormatted: string,
 *   isFreeDelivery: boolean,
 *   amountNeededForFreeDelivery: number,
 *   total: number,
 *   totalFormatted: string
 * }}
 */
export function calculatePricing(subtotal = 0) {
  const rawSubtotal = Math.max(0, Number(subtotal) || 0);
  const roundedSubtotal = round2(rawSubtotal);

  if (roundedSubtotal === 0) {
    return {
      subtotal: 0,
      subtotalFormatted: "0.00",
      tax: 0,
      taxFormatted: "0.00",
      deliveryFee: 0,
      deliveryFeeFormatted: "0.00",
      isFreeDelivery: true,
      amountNeededForFreeDelivery: PRICING_RULES.FREE_DELIVERY_THRESHOLD,
      total: 0,
      totalFormatted: "0.00",
    };
  }

  const tax = round2(roundedSubtotal * PRICING_RULES.TAX_RATE);
  const isFreeDelivery = roundedSubtotal >= PRICING_RULES.FREE_DELIVERY_THRESHOLD;
  const deliveryFee = isFreeDelivery ? 0 : PRICING_RULES.STANDARD_DELIVERY_FEE;
  const amountNeededForFreeDelivery = isFreeDelivery
    ? 0
    : round2(PRICING_RULES.FREE_DELIVERY_THRESHOLD - roundedSubtotal);
  const total = round2(roundedSubtotal + tax + deliveryFee);

  return {
    subtotal: roundedSubtotal,
    subtotalFormatted: roundedSubtotal.toFixed(2),
    tax,
    taxFormatted: tax.toFixed(2),
    deliveryFee,
    deliveryFeeFormatted: deliveryFee === 0 ? "FREE" : deliveryFee.toFixed(2),
    isFreeDelivery,
    amountNeededForFreeDelivery,
    total,
    totalFormatted: total.toFixed(2),
  };
}

export default calculatePricing;
