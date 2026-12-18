// API contract + service-to-database integration tests against an ephemeral SQLite database.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, startEphemeralApi } from '../helpers/in-process-server.js';

let api;
before(async () => { api = await startEphemeralApi(); });
after(async () => { await api.stop(); });

const isCents = (v) => Number.isInteger(v) && v >= 0;

describe('contract: GET /health', () => {
  test('reports status, version and environment', async () => {
    const res = await call(api.baseUrl, '/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok', version: 'test', environment: 'integration' });
  });
});

describe('contract: GET /api/products', () => {
  test('returns products with sku, name, priceCents and stock', async () => {
    const res = await call(api.baseUrl, '/api/products');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.products) && res.body.products.length > 0);
    for (const p of res.body.products) {
      assert.match(p.sku, /^[A-Z]{3}-\d{3}$/);
      assert.equal(typeof p.name, 'string');
      assert.ok(isCents(p.priceCents));
      assert.ok(Number.isInteger(p.stock));
    }
  });

  test('GET /api/products/:sku returns one product or 404', async () => {
    assert.equal((await call(api.baseUrl, '/api/products/CAP-004')).body.priceCents, 1999);
    const missing = await call(api.baseUrl, '/api/products/ZZZ-999');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, 'not_found');
  });
});

describe('contract: POST /api/quote', () => {
  test('returns lines and integer-cent totals', async () => {
    const res = await call(api.baseUrl, '/api/quote', { items: [{ sku: 'MUG-002', quantity: 2 }], jurisdiction: 'CA' });
    assert.equal(res.status, 200);
    for (const key of ['subtotalCents', 'discountCents', 'shippingCents', 'taxCents', 'totalCents']) {
      assert.ok(isCents(res.body[key]), `${key} should be integer cents`);
    }
    assert.equal(res.body.totalCents, res.body.subtotalCents - res.body.discountCents + res.body.shippingCents + res.body.taxCents);
    assert.deepEqual(res.body.lines, [{ sku: 'MUG-002', name: 'Enamel Camp Mug', unitPriceCents: 1650, quantity: 2 }]);
  });

  test('rejects invalid requests with 400 and a list of problems', async () => {
    const res = await call(api.baseUrl, '/api/quote', { items: [{ sku: 'bad', quantity: 0 }] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'validation_failed');
    assert.ok(res.body.details.length >= 2);
  });

  test('rejects malformed JSON with 400', async () => {
    const res = await call(api.baseUrl, '/api/quote', '{not json');
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_json');
  });

  test('maps domain errors to their status codes', async () => {
    const unknownCode = await call(api.baseUrl, '/api/quote', { items: [{ sku: 'TEE-001', quantity: 1 }], jurisdiction: 'CA', discountCode: 'NOPE' });
    assert.equal(unknownCode.status, 422);
    const tooMany = await call(api.baseUrl, '/api/quote', { items: [{ sku: 'LMP-008', quantity: 99 }], jurisdiction: 'CA' });
    assert.equal(tooMany.status, 409);
  });
});

describe('integration: POST /api/orders persists to the database', () => {
  test('creates an order, stores lines and decrements stock', async () => {
    const res = await call(api.baseUrl, '/api/orders', {
      items: [{ sku: 'SCK-007', quantity: 3 }],
      jurisdiction: 'MN',
      paymentToken: 'tok_test_ok',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'confirmed');
    assert.equal(res.body.totalCents, 4924);

    const row = api.db.prepare('SELECT total_cents FROM orders WHERE id = ?').get(res.body.id);
    assert.equal(row.total_cents, 4924);
    const { stock } = api.db.prepare("SELECT stock FROM products WHERE sku = 'SCK-007'").get();
    assert.equal(stock, 87);

    const fetched = await call(api.baseUrl, `/api/orders/${res.body.id}`);
    assert.deepEqual(fetched.body, res.body);
  });

  test('a declined payment writes nothing', async () => {
    const before = api.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    const res = await call(api.baseUrl, '/api/orders', {
      items: [{ sku: 'BAG-005', quantity: 1 }],
      jurisdiction: 'OR',
      paymentToken: 'tok_test_decline',
    });
    assert.equal(res.status, 402);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, before);
    assert.equal(api.db.prepare("SELECT stock FROM products WHERE sku = 'BAG-005'").get().stock, 200);
  });

  test('payment token is required for orders', async () => {
    const res = await call(api.baseUrl, '/api/orders', { items: [{ sku: 'BAG-005', quantity: 1 }], jurisdiction: 'OR' });
    assert.equal(res.status, 400);
  });
});

describe('frontend is served by the API tier', () => {
  test('GET / returns the storefront HTML', async () => {
    const res = await call(api.baseUrl, '/');
    assert.equal(res.status, 200);
    assert.match(res.contentType, /text\/html/);
    assert.match(res.text, /id="app"/);
  });

  test('path traversal is refused', async () => {
    const res = await call(api.baseUrl, '/..%2f..%2fpackage.json');
    assert.equal(res.status, 404);
  });
});
