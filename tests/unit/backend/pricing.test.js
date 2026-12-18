import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discountFor, lineTotal, quote, shippingFor, subtotal } from '../../../backend/src/pricing.js';

const tee = (quantity) => ({ sku: 'TEE-001', unitPriceCents: 2499, quantity });

test('lineTotal multiplies unit price by quantity', () => {
  assert.equal(lineTotal(tee(3)), 7497);
  assert.throws(() => lineTotal(tee(0)), RangeError);
  assert.throws(() => lineTotal({ unitPriceCents: 1.5, quantity: 1 }), TypeError);
});

test('subtotal sums every line', () => {
  assert.equal(subtotal([tee(1), { sku: 'MUG-002', unitPriceCents: 1650, quantity: 2 }]), 5799);
});

test('discountFor applies known codes case-insensitively', () => {
  assert.equal(discountFor(4998, 'SAVE10'), 500);
  assert.equal(discountFor(4998, 'save10'), 500);
  assert.equal(discountFor(4998, undefined), 0);
  assert.throws(() => discountFor(4998, 'BOGUS'), RangeError);
});

test('shipping is free at or above the threshold', () => {
  assert.equal(shippingFor(4999), 599);
  assert.equal(shippingFor(5000), 0);
  assert.equal(shippingFor(0), 0);
});

test('quote: standard cart below free-shipping threshold', () => {
  assert.deepEqual(quote([tee(2)], { jurisdiction: 'CA' }), {
    subtotalCents: 4998,
    discountCents: 0,
    shippingCents: 599,
    taxCents: 362,
    savingsCents: 0,
    totalCents: 5959,
  });
});

test('quote: tax is charged on the discounted amount', () => {
  assert.deepEqual(quote([tee(2)], { jurisdiction: 'CA', discountCode: 'SAVE10' }), {
    subtotalCents: 4998,
    discountCents: 500,
    shippingCents: 599,
    taxCents: 326,
    savingsCents: 500,
    totalCents: 5423,
  });
});

test('quote: free shipping and untaxed shipping', () => {
  const result = quote([{ sku: 'BTL-003', unitPriceCents: 3195, quantity: 2 }], { jurisdiction: 'TX' });
  assert.equal(result.shippingCents, 0);
  assert.equal(result.taxCents, 399);
  assert.equal(result.totalCents, 6789);
});

test('quote: savings include waived shipping', () => {
  const result = quote([{ sku: 'BTL-003', unitPriceCents: 3195, quantity: 2 }], { jurisdiction: 'TX' });
  assert.equal(result.savingsCents, 599);
});
