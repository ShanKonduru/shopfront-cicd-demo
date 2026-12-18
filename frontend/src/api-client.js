// Thin client for the Shopfront API. `fetchImpl` is injectable for tests.

export function createApiClient(baseUrl = '', fetchImpl = globalThis.fetch) {
  async function request(path, options = {}) {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    });
    const body = await res.json();
    if (!res.ok) {
      const err = new Error(body.message ?? `request failed with ${res.status}`);
      err.status = res.status;
      err.code = body.error;
      throw err;
    }
    return body;
  }

  return {
    products: () => request('/api/products').then((b) => b.products),
    quote: (cart) => request('/api/quote', { method: 'POST', body: JSON.stringify(cart) }),
    placeOrder: (order) => request('/api/orders', { method: 'POST', body: JSON.stringify(order) }),
  };
}
