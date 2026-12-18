import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../../backend/src/db.js';
import { authorize } from '../../../backend/src/payment-stub.js';
import { DomainError, getOrder, getProduct, listProducts, placeOrder, priceCart } from '../../../backend/src/store.js';

test('catalog is seeded and readable', () => {
  const db = openDatabase();
  assert.equal(listProducts(db).length, 8);
  assert.equal(getProduct(db, 'MUG-002').priceCents, 1650);
  assert.equal(getProduct(db, 'NOPE-000'), null);
});

test('priceCart uses database prices, not client prices', () => {
  const db = openDatabase();
  const result = priceCart(db, { items: [{ sku: 'MUG-002', quantity: 2, priceCents: 1 }], jurisdiction: 'CA' });
  assert.equal(result.subtotalCents, 3300);
  assert.equal(result.lines[0].unitPriceCents, 1650);
});

test('priceCart rejects unknown skus, excess quantity, empty carts and bad codes', () => {
  const db = openDatabase();
  assert.throws(() => priceCart(db, { items: [], jurisdiction: 'CA' }), { code: 'empty_cart' });
  assert.throws(() => priceCart(db, { items: [{ sku: 'ZZZ-999', quantity: 1 }], jurisdiction: 'CA' }), { code: 'unknown_sku' });
  assert.throws(() => priceCart(db, { items: [{ sku: 'LMP-008', quantity: 16 }], jurisdiction: 'CA' }), { code: 'insufficient_stock' });
  assert.throws(() => priceCart(db, { items: [{ sku: 'LMP-008', quantity: 1 }], jurisdiction: 'ZZ' }), DomainError);
});

test('placeOrder persists the order and decrements stock', () => {
  const db = openDatabase();
  const order = placeOrder(db, {
    items: [{ sku: 'TEE-001', quantity: 2 }],
    jurisdiction: 'CA',
    paymentToken: 'tok_test_ok',
  });
  assert.equal(order.totalCents, 5959);
  assert.match(order.authorizationId, /^auth_test_\d{6}$/);
  assert.deepEqual(getOrder(db, order.id), order);
  assert.equal(getProduct(db, 'TEE-001').stock, 118);
});

test('placeOrder rolls back when payment is declined', () => {
  const db = openDatabase();
  assert.throws(
    () => placeOrder(db, { items: [{ sku: 'TEE-001', quantity: 1 }], jurisdiction: 'CA', paymentToken: 'tok_test_decline' }),
    { code: 'payment_declined' },
  );
  assert.equal(getProduct(db, 'TEE-001').stock, 120);
  assert.equal(getOrder(db, 1), null);
});

test('payment stub rejects unknown tokens', () => {
  assert.deepEqual(authorize('tok_live_123', 100), { approved: false, reason: 'invalid_token' });
});
