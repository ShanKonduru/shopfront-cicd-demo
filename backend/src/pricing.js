import { assertCents, percentOf } from './money.js';
import { computeTax } from './tax.js';

export const FREE_SHIPPING_THRESHOLD_CENTS = 5000;
export const FLAT_SHIPPING_CENTS = 599;

// Discount codes in basis points of the merchandise subtotal.
export const DISCOUNT_CODES = Object.freeze({
  SAVE10: 1000,
  WELCOME5: 500,
});

export function lineTotal({ unitPriceCents, quantity }) {
  assertCents(unitPriceCents, 'unit price');
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new RangeError('quantity must be a positive integer');
  }
  return unitPriceCents * quantity;
}

export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}

export function discountFor(subtotalCents, code) {
  if (!code) return 0;
  const bps = DISCOUNT_CODES[String(code).toUpperCase()];
  if (bps === undefined) {
    throw new RangeError(`unknown discount code: ${code}`);
  }
  return percentOf(subtotalCents, bps);
}

export function shippingFor(merchandiseCents) {
  if (merchandiseCents === 0) return 0;
  return merchandiseCents >= FREE_SHIPPING_THRESHOLD_CENTS ? 0 : FLAT_SHIPPING_CENTS;
}

// Price a cart: merchandise, discount, shipping (free over the threshold, never taxed), tax.
// savingsCents = discount + any shipping we waived, shown to the customer as "You saved".
// Price a cart: merchandise, discount, shipping (free over the threshold, never taxed), tax.
// savingsCents = discount + any shipping we waived, shown to the customer as "You saved".
export function quote(lines, { discountCode, jurisdiction }) {
  const subtotalCents = subtotal(lines);
  const discountCents = discountFor(subtotalCents, discountCode);
  const merchandiseCents = subtotalCents - discountCents;
  const shippingCents = shippingFor(merchandiseCents);
  const waivedShippingCents = merchandiseCents > 0 && shippingCents === 0 ? FLAT_SHIPPING_CENTS : 0;
  const taxCents = computeTax(merchandiseCents, jurisdiction);
  return {
    subtotalCents,
    discountCents,
    shippingCents,
    taxCents,
    savingsCents: discountCents + waivedShippingCents,
    totalCents: merchandiseCents + shippingCents + taxCents,
  };
}
