// All money is handled as integer cents. Never use floating-point dollars for prices.

export function assertCents(value, label = 'amount') {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer number of cents`);
  }
  return value;
}

// Round half up: amount = numerator / denominator, all non-negative integers.
export function divideRoundHalfUp(numerator, denominator) {
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

// Percentage expressed in basis points (1% = 100 bps).
export function percentOf(cents, basisPoints) {
  assertCents(cents);
  return divideRoundHalfUp(cents * basisPoints, 10000);
}
