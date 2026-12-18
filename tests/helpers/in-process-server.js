// Starts the API in-process against a fresh, throwaway SQLite database file.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../backend/src/db.js';
import { createApp } from '../../api/src/server.js';

export async function startEphemeralApi() {
  const dir = mkdtempSync(join(tmpdir(), 'shopfront-it-'));
  const db = openDatabase(join(dir, 'test.db'));
  const server = createApp({ db, version: 'test', environment: 'integration' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    db,
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function call(baseUrl, path, body) {
  const res = await fetch(`${baseUrl}${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, body: json, text, contentType: res.headers.get('content-type') };
}
