import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCartRequest } from '../../../api/src/validation.js';

const valid = { items: [{ sku: 'TEE-001', quantity: 1 }], jurisdiction: 'CA' };

test('a well-formed cart request has no problems', () => {
  assert.deepEqual(validateCartRequest(valid), []);
  assert.deepEqual(validateCartRequest({ ...valid, discountCode: 'SAVE10' }), []);
});

test('non-object bodies are rejected', () => {
  assert.deepEqual(validateCartRequest(null), ['body must be a JSON object']);
  assert.deepEqual(validateCartRequest([]), ['body must be a JSON object']);
});

test('items are validated for sku format, quantity range and duplicates', () => {
  assert.ok(validateCartRequest({ ...valid, items: [] }).includes('items must be a non-empty array'));
  assert.ok(validateCartRequest({ ...valid, items: [{ sku: 'tee', quantity: 1 }] })[0].includes('sku'));
  assert.ok(validateCartRequest({ ...valid, items: [{ sku: 'TEE-001', quantity: 100 }] })[0].includes('quantity'));
  const dup = validateCartRequest({ ...valid, items: [{ sku: 'TEE-001', quantity: 1 }, { sku: 'TEE-001', quantity: 2 }] });
  assert.ok(dup.includes('items must not repeat a sku'));
});

test('jurisdiction, discount code and payment token are checked', () => {
  assert.ok(validateCartRequest({ items: valid.items }).includes('jurisdiction is required'));
  assert.ok(validateCartRequest({ ...valid, discountCode: 10 }).includes('discountCode must be a string'));
  assert.ok(validateCartRequest(valid, { requirePayment: true }).includes('paymentToken is required'));
  assert.deepEqual(validateCartRequest({ ...valid, paymentToken: 'tok_test_ok' }, { requirePayment: true }), []);
});
