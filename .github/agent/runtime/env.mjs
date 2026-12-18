// Minimal .env loader for local runs (CI passes secrets as environment variables).
// Existing environment variables always win; values are never logged.
import { existsSync, readFileSync } from 'node:fs';

export function loadEnvFile(path) {
  if (!path || !existsSync(path)) return [];
  const loaded = [];
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}
