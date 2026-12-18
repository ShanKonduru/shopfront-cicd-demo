// Core regression pack (runs on every PR): named scenarios on the checkout critical path.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { get, post } from '../../helpers/target.js';

const quoteOf = async (cart) => {
  const res = await post('/api/quote', cart);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};

describe('REG-CORE-01 browse catalog', () => {
  test('all eight catalog products are listed with prices', async () => {
    const { body } = await get('/api/products');
    assert.equal(body.products.length, 8);
    assert.ok(body.products.every((p) => p.priceCents > 0));
  });
});

describe('REG-CORE-02 standard cart quote', () => {
  test('2 x tee shipped to CA', async () => {
    const q = await quoteOf({ items: [{ sku: 'TEE-001', quantity: 2 }], jurisdiction: 'CA' });
    assert.deepEqual(
      [q.subtotalCents, q.discountCents, q.shippingCents, q.taxCents, q.totalCents],
      [4998, 0, 599, 362, 5959],
    );
  });
});

describe('REG-CORE-03 discount code', () => {
  test('SAVE10 discounts merchandise and tax follows the discounted amount', async () => {
    const q = await quoteOf({ items: [{ sku: 'TEE-001', quantity: 2 }], jurisdiction: 'CA', discountCode: 'SAVE10' });
    assert.deepEqual(
      [q.subtotalCents, q.discountCents, q.shippingCents, q.taxCents, q.totalCents],
      [4998, 500, 599, 326, 5423],
    );
  });
});

describe('REG-CORE-04 free shipping threshold', () => {
  test('orders of $50 or more ship free', async () => {
    const q = await quoteOf({ items: [{ sku: 'BTL-003', quantity: 2 }], jurisdiction: 'TX' });
    assert.equal(q.shippingCents, 0);
    assert.equal(q.totalCents, 6789);
  });
});

describe('REG-CORE-05 checkout and order retrieval', () => {
  test('order total equals the quote and the order can be read back', async () => {
    const cart = { items: [{ sku: 'SCK-007', quantity: 3 }], jurisdiction: 'MN' };
    const q = await quoteOf(cart);
    const order = await post('/api/orders', { ...cart, paymentToken: 'tok_test_ok' });
    assert.equal(order.status, 201);
    assert.equal(order.body.totalCents, q.totalCents);
    assert.equal(order.body.totalCents, 4924);
    const again = await get(`/api/orders/${order.body.id}`);
    assert.deepEqual(again.body, order.body);
  });
});

describe('REG-CORE-06 declined payment', () => {
  test('a declined card returns 402 and does not reduce stock', async () => {
    const before = (await get('/api/products/BAG-005')).body.stock;
    const res = await post('/api/orders', { items: [{ sku: 'BAG-005', quantity: 2 }], jurisdiction: 'CO', paymentToken: 'tok_test_decline' });
    assert.equal(res.status, 402);
    assert.equal((await get('/api/products/BAG-005')).body.stock, before);
  });
});

describe('REG-CORE-07 stock protection', () => {
  test('ordering more than available stock is refused', async () => {
    const res = await post('/api/quote', { items: [{ sku: 'LMP-008', quantity: 40 }], jurisdiction: 'CA' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'insufficient_stock');
  });
});
