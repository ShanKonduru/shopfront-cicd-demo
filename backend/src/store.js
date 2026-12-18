import { transaction } from './db.js';
import { authorize } from './payment-stub.js';
import { quote } from './pricing.js';

export class DomainError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const toProduct = (row) => ({ sku: row.sku, name: row.name, priceCents: row.price_cents, stock: row.stock });

export function listProducts(db) {
  return db.prepare('SELECT sku, name, price_cents, stock FROM products ORDER BY sku').all().map(toProduct);
}

export function getProduct(db, sku) {
  const row = db.prepare('SELECT sku, name, price_cents, stock FROM products WHERE sku = ?').get(sku);
  return row ? toProduct(row) : null;
}

// Resolve cart items against the catalog (prices always come from the database, never the client).
function resolveLines(db, items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new DomainError('empty_cart', 'cart must contain at least one item');
  }
  return items.map(({ sku, quantity }) => {
    const product = getProduct(db, sku);
    if (!product) throw new DomainError('unknown_sku', `unknown product: ${sku}`, 404);
    if (quantity > product.stock) {
      throw new DomainError('insufficient_stock', `only ${product.stock} of ${sku} in stock`, 409);
    }
    return { sku, name: product.name, unitPriceCents: product.priceCents, quantity };
  });
}

function priceOrThrow(lines, options) {
  try {
    return quote(lines, options);
  } catch (err) {
    if (err instanceof RangeError) throw new DomainError('invalid_request', err.message);
    throw err;
  }
}

export function priceCart(db, { items, jurisdiction, discountCode }) {
  const lines = resolveLines(db, items);
  return { lines, ...priceOrThrow(lines, { jurisdiction, discountCode }) };
}

export function placeOrder(db, { items, jurisdiction, discountCode, paymentToken }) {
  return transaction(db, () => {
    const { lines, ...totals } = priceCart(db, { items, jurisdiction, discountCode });
    const payment = authorize(paymentToken, totals.totalCents);
    if (!payment.approved) {
      throw new DomainError('payment_declined', `payment not approved: ${payment.reason}`, 402);
    }
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO orders (jurisdiction, discount_code, subtotal_cents, discount_cents, shipping_cents,
           tax_cents, total_cents, authorization_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        jurisdiction,
        discountCode ?? null,
        totals.subtotalCents,
        totals.discountCents,
        totals.shippingCents,
        totals.taxCents,
        totals.totalCents,
        payment.authorizationId,
        new Date().toISOString(),
      );
    const orderId = Number(lastInsertRowid);
    const insertLine = db.prepare('INSERT INTO order_lines (order_id, sku, quantity, unit_price_cents) VALUES (?, ?, ?, ?)');
    const decrement = db.prepare('UPDATE products SET stock = stock - ? WHERE sku = ?');
    for (const line of lines) {
      insertLine.run(orderId, line.sku, line.quantity, line.unitPriceCents);
      decrement.run(line.quantity, line.sku);
    }
    return getOrder(db, orderId);
  });
}

export function getOrder(db, id) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!row) return null;
  const lines = db
    .prepare('SELECT sku, quantity, unit_price_cents FROM order_lines WHERE order_id = ? ORDER BY rowid')
    .all(id)
    .map((l) => ({ sku: l.sku, quantity: l.quantity, unitPriceCents: l.unit_price_cents }));
  return {
    id: row.id,
    status: 'confirmed',
    jurisdiction: row.jurisdiction,
    discountCode: row.discount_code,
    lines,
    subtotalCents: row.subtotal_cents,
    discountCents: row.discount_cents,
    shippingCents: row.shipping_cents,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
    authorizationId: row.authorization_id,
    createdAt: row.created_at,
  };
}
