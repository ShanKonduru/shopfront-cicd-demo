import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertCents, divideRoundHalfUp, percentOf } from '../../../backend/src/money.js';
import { computeTax, isSupportedJurisdiction } from '../../../backend/src/tax.js';

test('assertCents accepts integer cents and rejects floats or negatives', () => {
  assert.equal(assertCents(0), 0);
  assert.equal(assertCents(1999), 1999);
  assert.throws(() => assertCents(19.99), TypeError);
  assert.throws(() => assertCents(-1), TypeError);
});

test('divideRoundHalfUp rounds halves up', () => {
  assert.equal(divideRoundHalfUp(5, 2), 3);
  assert.equal(divideRoundHalfUp(4, 3), 1);
  assert.equal(divideRoundHalfUp(5, 3), 2);
});

test('percentOf works in basis points', () => {
  assert.equal(percentOf(4998, 1000), 500);
  assert.equal(percentOf(125, 1000), 13);
  assert.equal(percentOf(0, 1000), 0);
});

test('computeTax applies the jurisdiction rate', () => {
  assert.equal(computeTax(10000, 'CA'), 725);
  assert.equal(computeTax(4000, 'NY-NYC'), 355);
  assert.equal(computeTax(1650, 'TX'), 103);
});

test('computeTax is zero for a zero amount or a zero-rate state', () => {
  assert.equal(computeTax(0, 'TX'), 0);
  assert.equal(computeTax(1275, 'OR'), 0);
});

test('computeTax rejects unknown jurisdictions', () => {
  assert.equal(isSupportedJurisdiction('ZZ'), false);
  assert.throws(() => computeTax(1000, 'ZZ'), RangeError);
});
