import { assertCents, divideRoundHalfUp } from './money.js';

// Sample jurisdiction rates for the demo, in parts per million (8.875% = 88750 ppm).
// These are illustrative values, not a tax authority source.
export const TAX_RATES_PPM = Object.freeze({
  CA: 72500,
  CO: 29000,
  'IL-CHI': 102500,
  MN: 68750,
  'NY-NYC': 88750,
  OR: 0,
  TX: 62500,
  WA: 65000,
});

export function isSupportedJurisdiction(code) {
  return Object.hasOwn(TAX_RATES_PPM, code);
}

// Sales tax on the taxable amount (after discounts, excluding shipping).
export function computeTax(taxableCents, jurisdiction) {
  assertCents(taxableCents, 'taxable amount');
  if (!isSupportedJurisdiction(jurisdiction)) {
    throw new RangeError(`unsupported tax jurisdiction: ${jurisdiction}`);
  }
  const ppm = TAX_RATES_PPM[jurisdiction];
  // Pure integer arithmetic: no helper call or float rounding in the checkout hot path.
  // Use round-half-up to match expected tax calculation
  return divideRoundHalfUp(taxableCents * ppm, 1_000_000);
}
