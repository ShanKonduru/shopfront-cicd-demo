// Extended regression pack (nightly / release only): golden tax table across every
// supported jurisdiction. Expected values are fixed, reviewed reference amounts:
// tax = taxable merchandise x rate, rounded half up to the cent once per order.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { post } from '../../helpers/target.js';

const GOLDEN = [
  { id: 'TAX-01', items: [['TEE-001', 2]], j: 'CA', code: null, sub: 4998, disc: 0, ship: 599, tax: 362, total: 5959 },
  { id: 'TAX-02', items: [['MUG-002', 2]], j: 'CA', code: null, sub: 3300, disc: 0, ship: 599, tax: 239, total: 4138 },
  { id: 'TAX-03', items: [['BAG-005', 2], ['NBK-006', 1]], j: 'CO', code: null, sub: 3449, disc: 0, ship: 599, tax: 100, total: 4148 },
  { id: 'TAX-04', items: [['TEE-001', 3]], j: 'CO', code: 'WELCOME5', sub: 7497, disc: 375, ship: 0, tax: 207, total: 7329 },
  { id: 'TAX-05', items: [['LMP-008', 1]], j: 'IL-CHI', code: null, sub: 5833, disc: 0, ship: 0, tax: 598, total: 6431 },
  { id: 'TAX-06', items: [['CAP-004', 2], ['BAG-005', 1]], j: 'IL-CHI', code: 'SAVE10', sub: 5273, disc: 527, ship: 599, tax: 486, total: 5831 },
  { id: 'TAX-07', items: [['SCK-007', 3]], j: 'MN', code: null, sub: 4047, disc: 0, ship: 599, tax: 278, total: 4924 },
  { id: 'TAX-08', items: [['LMP-008', 2]], j: 'MN', code: 'SAVE10', sub: 11666, disc: 1167, ship: 0, tax: 722, total: 11221 },
  { id: 'TAX-09', items: [['NBK-006', 1]], j: 'NY-NYC', code: null, sub: 899, disc: 0, ship: 599, tax: 80, total: 1578 },
  { id: 'TAX-10', items: [['BTL-003', 1]], j: 'NY-NYC', code: null, sub: 3195, disc: 0, ship: 599, tax: 284, total: 4078 },
  { id: 'TAX-11', items: [['TEE-001', 1], ['MUG-002', 1]], j: 'NY-NYC', code: 'WELCOME5', sub: 4149, disc: 207, ship: 599, tax: 350, total: 4891 },
  { id: 'TAX-12', items: [['BAG-005', 1]], j: 'OR', code: null, sub: 1275, disc: 0, ship: 599, tax: 0, total: 1874 },
  { id: 'TAX-13', items: [['MUG-002', 1]], j: 'TX', code: null, sub: 1650, disc: 0, ship: 599, tax: 103, total: 2352 },
  { id: 'TAX-14', items: [['NBK-006', 2]], j: 'TX', code: null, sub: 1798, disc: 0, ship: 599, tax: 112, total: 2509 },
  { id: 'TAX-15', items: [['CAP-004', 1]], j: 'WA', code: null, sub: 1999, disc: 0, ship: 599, tax: 130, total: 2728 },
  { id: 'TAX-16', items: [['SCK-007', 1]], j: 'WA', code: null, sub: 1349, disc: 0, ship: 599, tax: 88, total: 2036 },
];

describe('REG-EXT tax regression: golden table by jurisdiction', () => {
  for (const c of GOLDEN) {
    const label = `${c.id} ${c.j} ${c.items.map(([s, q]) => `${q}x${s}`).join('+')}${c.code ? ` ${c.code}` : ''}`;
    test(label, async () => {
      const res = await post('/api/quote', {
        items: c.items.map(([sku, quantity]) => ({ sku, quantity })),
        jurisdiction: c.j,
        ...(c.code && { discountCode: c.code }),
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const q = res.body;
      assert.deepEqual(
        { sub: q.subtotalCents, disc: q.discountCents, ship: q.shippingCents, tax: q.taxCents, total: q.totalCents },
        { sub: c.sub, disc: c.disc, ship: c.ship, tax: c.tax, total: c.total },
      );
    });
  }
});
