// Smoke: is the deployed environment alive, and does the one critical journey work end to end?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, post } from '../helpers/target.js';

test('health endpoint reports ok', async () => {
  const res = await get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('storefront page loads', async () => {
  const res = await get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /Shopfront/);
});

test('critical journey: browse -> add to cart -> checkout with test payment', async () => {
  const { body: catalog } = await get('/api/products');
  const product = catalog.products.find((p) => p.sku === 'MUG-002');
  assert.ok(product, 'catalog contains MUG-002');

  const cart = { items: [{ sku: product.sku, quantity: 1 }], jurisdiction: 'TX' };
  const quote = await post('/api/quote', cart);
  assert.equal(quote.status, 200);

  const order = await post('/api/orders', { ...cart, paymentToken: 'tok_test_ok' });
  assert.equal(order.status, 201);
  assert.equal(order.body.totalCents, quote.body.totalCents, 'charged amount matches the quote');

  const fetched = await get(`/api/orders/${order.body.id}`);
  assert.equal(fetched.body.status, 'confirmed');
});
