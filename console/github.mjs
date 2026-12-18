// Minimal GitHub REST client for the control tower. Uses the presenter's own `gh` login.
// Conditional requests (ETag) keep polling cheap: 304 responses don't count against the rate limit.
import { execFileSync } from 'node:child_process';

export function ghToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('No GitHub credentials: run `gh auth login` first (or set GH_TOKEN).');
  }
}

export function detectRepo() {
  if (process.env.GH_REPO) return process.env.GH_REPO;
  try {
    return execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('Could not detect the repository: run from the repo folder or set GH_REPO=owner/name.');
  }
}

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createGitHub({ token, repo }) {
  const cache = new Map(); // url -> { etag, body }
  let rate = { remaining: null, reset: null };

  async function request(method, path, { body, accept = 'application/vnd.github+json', cacheable = method === 'GET' } = {}) {
    const url = path.startsWith('http') ? path : `https://api.github.com${path.replace('{repo}', repo)}`;
    const key = `${accept} ${url}`;
    const headers = {
      authorization: `Bearer ${token}`,
      accept,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'release-control-tower',
    };
    const hit = cacheable ? cache.get(key) : null;
    if (hit?.etag) headers['if-none-match'] = hit.etag;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    rate = { remaining: res.headers.get('x-ratelimit-remaining'), reset: res.headers.get('x-ratelimit-reset') };
    if (res.status === 304 && hit) return hit.body;
    const text = await res.text();
    const data = !text ? null : res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    if (!res.ok) {
      const detail = data?.errors?.map((e) => e.message ?? e).filter(Boolean).join('; ');
      throw new GitHubError(res.status, `${data?.message ?? res.statusText}${detail ? ` (${detail})` : ''}`);
    }
    if (cacheable && res.headers.get('etag')) cache.set(key, { etag: res.headers.get('etag'), body: data });
    return data;
  }

  return {
    repo,
    rate: () => rate,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body) => request('POST', path, { body, cacheable: false }),
    put: (path, body) => request('PUT', path, { body, cacheable: false }),
    patch: (path, body) => request('PATCH', path, { body, cacheable: false }),
  };
}
