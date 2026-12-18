import { createApiClient } from './api-client.js';
import { addToCart, formatMoney, formatOrderNumber, itemCount, removeFromCart, summaryRows } from './cart-view.js';

const api = createApiClient();
const state = { products: [], cart: [], jurisdiction: 'CA', discountCode: '' };
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, text = '') {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  if (text) node.textContent = text;
  return node;
}

function renderProducts() {
  const list = $('products');
  list.replaceChildren(
    ...state.products.map((p) => {
      const card = el('li', { class: 'product', 'data-sku': p.sku });
      card.append(el('h3', {}, p.name), el('p', { class: 'price' }, formatMoney(p.priceCents)));
      const button = el('button', { type: 'button', 'data-testid': `add-${p.sku}` }, 'Add to cart');
      button.addEventListener('click', () => {
        state.cart = addToCart(state.cart, p.sku);
        refresh();
      });
      card.append(button);
      return card;
    }),
  );
}

async function refresh() {
  $('cart-count').textContent = String(itemCount(state.cart));
  const lines = $('cart-lines');
  lines.replaceChildren(
    ...state.cart.map((item) => {
      const li = el('li', {}, `${item.sku} × ${item.quantity} `);
      const remove = el('button', { type: 'button', class: 'link' }, 'remove');
      remove.addEventListener('click', () => {
        state.cart = removeFromCart(state.cart, item.sku);
        refresh();
      });
      li.append(remove);
      return li;
    }),
  );
  const summary = $('summary');
  $('checkout').disabled = state.cart.length === 0;
  if (state.cart.length === 0) {
    summary.replaceChildren(el('p', { class: 'muted' }, 'Your cart is empty.'));
    return;
  }
  try {
    const quote = await api.quote(cartRequest());
    summary.replaceChildren(
      ...summaryRows(quote).map((row) => {
        const div = el('div', { class: row.emphasis ? 'row total' : 'row' });
        div.append(el('span', {}, row.label), el('span', {}, row.value));
        return div;
      }),
    );
  } catch (err) {
    summary.replaceChildren(el('p', { class: 'error' }, err.message));
  }
}

function cartRequest() {
  return {
    items: state.cart,
    jurisdiction: state.jurisdiction,
    ...(state.discountCode && { discountCode: state.discountCode }),
  };
}

async function checkout() {
  const status = $('status');
  try {
    const order = await api.placeOrder({ ...cartRequest(), paymentToken: 'tok_test_ok' });
    status.textContent = `Order ${formatOrderNumber(order.id)} confirmed — ${formatMoney(order.totalCents)} charged to the test card.`;
    state.cart = [];
    refresh();
  } catch (err) {
    status.textContent = `Checkout failed: ${err.message}`;
  }
}

$('jurisdiction').addEventListener('change', (e) => {
  state.jurisdiction = e.target.value;
  refresh();
});
$('discount').addEventListener('change', (e) => {
  state.discountCode = e.target.value.trim();
  refresh();
});
$('checkout').addEventListener('click', checkout);

api.products().then((products) => {
  state.products = products;
  renderProducts();
  refresh();
});
