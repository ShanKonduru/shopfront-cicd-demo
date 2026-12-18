import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomainError, getOrder, getProduct, listProducts, placeOrder, priceCart } from '../../backend/src/store.js';
import { validateCartRequest } from './validation.js';

const FRONTEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'src');
const MAX_BODY_BYTES = 64 * 1024;
const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', 'request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    throw new HttpError(400, 'invalid_json', 'request body is not valid JSON');
  }
}

function requireValid(body, options) {
  const problems = validateCartRequest(body, options);
  if (problems.length) throw new HttpError(400, 'validation_failed', 'request is invalid', problems);
}

async function serveStatic(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = normalize(join(FRONTEND_DIR, relative));
  if (!file.startsWith(FRONTEND_DIR) || !CONTENT_TYPES[extname(file)]) return false;
  try {
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export function createApp({ db, version = 'dev', environment = 'local' }) {
  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;

    if (req.method === 'GET' && pathname === '/health') {
      db.prepare('SELECT 1').get();
      return send(res, 200, { status: 'ok', version, environment });
    }
    if (req.method === 'GET' && pathname === '/api/products') {
      return send(res, 200, { products: listProducts(db) });
    }
    const productMatch = pathname.match(/^\/api\/products\/([A-Z]{3}-\d{3})$/);
    if (req.method === 'GET' && productMatch) {
      const product = getProduct(db, productMatch[1]);
      if (!product) throw new HttpError(404, 'not_found', 'product not found');
      return send(res, 200, product);
    }
    if (req.method === 'POST' && pathname === '/api/quote') {
      const body = await readJson(req);
      requireValid(body);
      return send(res, 200, priceCart(db, body));
    }
    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readJson(req);
      requireValid(body, { requirePayment: true });
      return send(res, 201, placeOrder(db, body));
    }
    const orderMatch = pathname.match(/^\/api\/orders\/(\d+)$/);
    if (req.method === 'GET' && orderMatch) {
      const order = getOrder(db, Number(orderMatch[1]));
      if (!order) throw new HttpError(404, 'not_found', 'order not found');
      return send(res, 200, order);
    }
    if (req.method === 'GET' && (await serveStatic(res, pathname))) return undefined;
    throw new HttpError(404, 'not_found', 'route not found');
  }

  return createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof HttpError || err instanceof DomainError) {
        send(res, err.status, { error: err.code, message: err.message, ...(err.details && { details: err.details }) });
      } else {
        process.stderr.write(`unhandled error: ${err.stack}\n`);
        send(res, 500, { error: 'internal_error', message: 'unexpected server error' });
      }
    }
  });
}
