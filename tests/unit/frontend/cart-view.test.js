import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToCart, formatMoney, formatOrderNumber, itemCount, removeFromCart, summaryRows } from '../../../frontend/src/cart-view.js';
import { createApiClient } from '../../../frontend/src/api-client.js';

test('formatMoney renders cents as US dollars', () => {
  assert.equal(formatMoney(0), '$0.00');
  assert.equal(formatMoney(5), '$0.05');
  assert.equal(formatMoney(123456), '$1,234.56');
  assert.equal(formatMoney(-500), '-$5.00');
  assert.throws(() => formatMoney(1.5), TypeError);
});

test('cart add, merge, remove and count', () => {
  let cart = addToCart([], 'TEE-001');
  cart = addToCart(cart, 'TEE-001', 2);
  cart = addToCart(cart, 'MUG-002');
  assert.deepEqual(cart, [{ sku: 'TEE-001', quantity: 3 }, { sku: 'MUG-002', quantity: 1 }]);
  assert.equal(itemCount(cart), 4);
  assert.deepEqual(removeFromCart(cart, 'TEE-001'), [{ sku: 'MUG-002', quantity: 1 }]);
});

test('summaryRows shows discount and free shipping', () => {
  const rows = summaryRows({ subtotalCents: 6390, discountCents: 639, shippingCents: 0, taxCents: 359, totalCents: 6110 });
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [
    ['Subtotal', '$63.90'],
    ['Discount', '-$6.39'],
    ['Shipping', 'Free'],
    ['Tax', '$3.59'],
    ['Total', '$61.10'],
  ]);
  assert.equal(rows.at(-1).emphasis, true);
});

test('summaryRows omits a zero discount', () => {
  const rows = summaryRows({ subtotalCents: 1650, discountCents: 0, shippingCents: 599, taxCents: 103, totalCents: 2352 });
  assert.deepEqual(rows.map((r) => r.label), ['Subtotal', 'Shipping', 'Tax', 'Total']);
});

test('api client surfaces API errors with status and code', async () => {
  const fakeFetch = async (url) => ({
    ok: !url.endsWith('/api/orders'),
    status: url.endsWith('/api/orders') ? 402 : 200,
    json: async () => (url.endsWith('/api/orders') ? { error: 'payment_declined', message: 'declined' } : { products: [{ sku: 'TEE-001' }] }),
  });
  const api = createApiClient('http://shop.test', fakeFetch);
  assert.deepEqual(await api.products(), [{ sku: 'TEE-001' }]);
  await assert.rejects(api.placeOrder({}), { status: 402, code: 'payment_declined' });
});

test('formatOrderNumber pads order ids', () => {
  assert.equal(formatOrderNumber(42), 'SF-000042');
  assert.equal(formatOrderNumber(1234567), 'SF-1234567');
  assert.throws(() => formatOrderNumber(0), RangeError);
});
