// Smoke and regression packs run against a deployed environment given by BASE_URL.
import { call } from './in-process-server.js';

export function targetUrl() {
  const url = process.env.BASE_URL;
  if (!url) throw new Error('BASE_URL is not set: deploy an environment first (scripts/ci/deploy-ephemeral.sh)');
  return url.replace(/\/$/, '');
}

export const get = (path) => call(targetUrl(), path);
export const post = (path, body) => call(targetUrl(), path, body);
