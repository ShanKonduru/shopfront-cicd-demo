// Request validation for the public API. Returns a list of problems; empty means valid.

const SKU = /^[A-Z]{3}-\d{3}$/;
const MAX_QTY = 99;

export function validateCartRequest(body, { requirePayment = false } = {}) {
  const problems = [];
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return ['body must be a JSON object'];
  }
  const { items, jurisdiction, discountCode, paymentToken } = body;
  if (!Array.isArray(items) || items.length === 0) {
    problems.push('items must be a non-empty array');
  } else {
    items.forEach((item, i) => {
      if (!item || typeof item.sku !== 'string' || !SKU.test(item.sku)) {
        problems.push(`items[${i}].sku must look like ABC-123`);
      }
      if (!Number.isInteger(item?.quantity) || item.quantity < 1 || item.quantity > MAX_QTY) {
        problems.push(`items[${i}].quantity must be an integer from 1 to ${MAX_QTY}`);
      }
    });
    const skus = items.map((i) => i?.sku);
    if (new Set(skus).size !== skus.length) problems.push('items must not repeat a sku');
  }
  if (typeof jurisdiction !== 'string' || jurisdiction.length === 0) {
    problems.push('jurisdiction is required');
  }
  if (discountCode !== undefined && discountCode !== null && typeof discountCode !== 'string') {
    problems.push('discountCode must be a string');
  }
  if (requirePayment && (typeof paymentToken !== 'string' || paymentToken.length === 0)) {
    problems.push('paymentToken is required');
  }
  return problems;
}
