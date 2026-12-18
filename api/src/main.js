import { readFileSync } from 'node:fs';
import { openDatabase } from '../../backend/src/db.js';
import { createApp } from './server.js';

function readVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../../build-info.json', import.meta.url), 'utf8')).version;
  } catch {
    return 'dev';
  }
}

const port = Number(process.env.PORT ?? 3000);
const db = openDatabase(process.env.DB_PATH ?? ':memory:');
const app = createApp({ db, version: readVersion(), environment: process.env.APP_ENV ?? 'local' });

app.listen(port, () => {
  process.stdout.write(`shopfront listening on http://localhost:${port}\n`);
});
