// Pure view logic for the storefront (no DOM), so it can be unit-tested in Node.

export function formatMoney(cents) {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer');
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

// Customer-facing order reference, e.g. 42 -> "SF-000042".
export function formatOrderNumber(id) {
  if (!Number.isInteger(id) || id < 1) throw new RangeError('order id must be a positive integer');
  return `SF-${String(id).padStart(6, '0')}`;
}

export function addToCart(cart, sku, quantity = 1) {
  const existing = cart.find((item) => item.sku === sku);
  if (existing) {
    return cart.map((item) => (item.sku === sku ? { ...item, quantity: item.quantity + quantity } : item));
  }
  return [...cart, { sku, quantity }];
}

export function removeFromCart(cart, sku) {
  return cart.filter((item) => item.sku !== sku);
}

export function itemCount(cart) {
  return cart.reduce((n, item) => n + item.quantity, 0);
}

// Turn an API quote into the rows the summary panel renders.
export function summaryRows(quote) {
  const rows = [{ label: 'Subtotal', value: formatMoney(quote.subtotalCents) }];
  if (quote.discountCents > 0) rows.push({ label: 'Discount', value: formatMoney(-quote.discountCents) });
  rows.push({ label: 'Shipping', value: quote.shippingCents === 0 ? 'Free' : formatMoney(quote.shippingCents) });
  rows.push({ label: 'Tax', value: formatMoney(quote.taxCents) });
  rows.push({ label: 'Total', value: formatMoney(quote.totalCents), emphasis: true });
  return rows;
}
