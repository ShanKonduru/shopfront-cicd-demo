// Release Control Tower: a local web console for the governed CI/CD demo.
// Shows each change moving through the gates and the agent loop, and lets a human make the decisions.
// Every decision is the real GitHub action (PR review, merge, environment approval) performed with the
// presenter's own `gh` login, so GitHub's rules still enforce everything and GitHub keeps the audit trail.
//
// usage: node console/server.mjs   (or: npm run console)   then open http://localhost:4800
// env:   PORT (default 4800), GH_REPO=owner/name (default: detected), GH_TOKEN (default: `gh auth token`)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitHub, detectRepo, ghToken, GitHubError } from './github.mjs';
import { buildState } from './model.mjs';

const PORT = Number(process.env.PORT ?? 4800);
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const READINESS_CHECK = 'Release readiness (GO/NO-GO)';
const GATED = ['PR Validation', 'Nightly Regression', 'Release'];
const held = (r) => r.conclusion === 'action_required';

const gh = createGitHub({ token: ghToken(), repo: detectRepo() });
const me = await gh.get('/user');
const llm = await loadLlmSettings();
const STARTED = Date.now();
const doneJobs = new Map(); // completed runs never change: cache their jobs for good

async function loadLlmSettings() {
  const read = async (name) => {
    try { return (await gh.get(`/repos/{repo}/actions/variables/${name}`)).value; } catch { return null; }
  };
  const [provider, override, model, deployment] = await Promise.all(
    ['DEFAULT_LLM_PROVIDER', 'AGENT_LLM_PROVIDER', 'AGENT_MODEL', 'AZURE_DEPLOYMENT'].map(read));
  const p = (override ?? provider ?? 'azure').toLowerCase();
  return { provider: p, model: model ?? (p === 'azure' ? deployment : null) };
}

// ---------- state (shared by all browser tabs; refreshed at most every 3 s) ----------
let snapshot = null;
let inflight = null;

async function jobsFor(run) {
  if (doneJobs.has(run.id)) return doneJobs.get(run.id);
  const { jobs } = await gh.get(`/repos/{repo}/actions/runs/${run.id}/jobs?per_page=50&filter=latest`);
  if (run.status === 'completed') doneJobs.set(run.id, jobs);
  return jobs;
}

async function collect(all) {
  const [{ workflow_runs: runs }, prs] = await Promise.all([
    gh.get('/repos/{repo}/actions/runs?per_page=40'),
    gh.get('/repos/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=8'),
  ]);
  const gated = runs.filter((r) => GATED.includes(r.name) && !held(r)).slice(0, 16);
  const jobsByRun = new Map(await Promise.all(gated.map(async (r) => [r.id, await jobsFor(r)])));
  const reviewsByPr = new Map(await Promise.all(prs.map(async (p) => [p.number, await gh.get(`/repos/{repo}/pulls/${p.number}/reviews?per_page=50`)])));
  const waiting = runs.filter((r) => r.name === 'Release' && r.status === 'waiting');
  const pendingByRun = new Map(await Promise.all(waiting.map(async (r) => [r.id, await gh.get(`/repos/{repo}/actions/runs/${r.id}/pending_deployments`)])));
  return buildState({ runs, jobsByRun, prs, reviewsByPr, pendingByRun, me, repo: gh.repo, llm, since: all ? 0 : STARTED });
}

async function state({ fresh = false, all = false } = {}) {
  if (all) return collect(true);
  if (!fresh && snapshot && Date.now() - snapshot.at < 3000) return snapshot.data;
  inflight ??= collect(false).then((data) => { snapshot = { at: Date.now(), data }; return data; }).finally(() => { inflight = null; });
  return inflight;
}

// ---------- pull request detail ----------
async function prDetail(n) {
  const pr = await gh.get(`/repos/{repo}/pulls/${n}`);
  const [files, reviews, comments] = await Promise.all([
    gh.get(`/repos/{repo}/pulls/${n}/files?per_page=50`),
    gh.get(`/repos/{repo}/pulls/${n}/reviews?per_page=50`),
    gh.get(`/repos/{repo}/issues/${n}/comments?per_page=50`),
  ]);
  const readinessComment = [...comments].reverse().find((c) => c.body?.includes('<!-- readiness:'));
  const render = (text) => (text ? gh.post('/markdown', { text, mode: 'gfm', context: gh.repo }) : Promise.resolve(''));
  const [bodyHtml, readinessHtml] = await Promise.all([render(pr.body), render(readinessComment?.body)]);
  const readiness = await readinessFor(pr.head.sha);
  const isAgent = pr.head.ref.startsWith('agent/');
  return {
    number: pr.number, title: pr.title, url: pr.html_url, state: pr.merged_at ? 'merged' : pr.state, draft: pr.draft,
    author: pr.user.login, authorIsBot: pr.user.type === 'Bot', isAgent, head: pr.head.ref, base: pr.base.ref, sha: pr.head.sha,
    additions: pr.additions, deletions: pr.deletions, mergeableState: pr.mergeable_state,
    bodyHtml, readinessHtml, readiness,
    files: files.map((f) => ({ name: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? '' })),
    reviews: reviews.map((r) => ({ user: r.user.login, state: r.state, body: r.body, at: r.submitted_at, url: r.html_url })),
    me: me.login,
    canReview: pr.user.login !== me.login && pr.state === 'open',
  };
}

// GO/NO-GO for a commit, read from the required check itself (not from our own model).
async function readinessFor(sha) {
  const { check_runs: checks } = await gh.get(`/repos/{repo}/commits/${sha}/check-runs?per_page=100`, { cacheable: false });
  const check = checks.filter((c) => c.name.endsWith(READINESS_CHECK)).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
  if (!check) return { decision: null, status: 'missing' };
  if (check.status !== 'completed') return { decision: null, status: 'running', url: check.html_url };
  return { decision: check.conclusion === 'success' ? 'GO' : 'NO-GO', status: check.conclusion, url: check.html_url };
}

// ---------- actions: each one is the real GitHub action, as the signed-in user ----------
const actions = {
  async review(n, { event, body }) {
    if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(event)) throw new GitHubError(400, 'Unknown review type');
    if (event !== 'APPROVE' && !body?.trim()) throw new GitHubError(400, 'Add a comment explaining what needs to change');
    const review = await gh.post(`/repos/{repo}/pulls/${n}/reviews`, {
      event, body: body?.trim() || 'Approved in the Release Control Tower after reviewing the diagnosis, the diff and the guardrail checks.',
    });
    return { message: `${event === 'APPROVE' ? 'Approved' : event === 'REQUEST_CHANGES' ? 'Changes requested' : 'Commented'} on #${n}`, url: review.html_url };
  },

  async merge(n) {
    const pr = await gh.get(`/repos/{repo}/pulls/${n}`, { cacheable: false });
    if (pr.state !== 'open') throw new GitHubError(409, `#${n} is not open`);
    const readiness = await readinessFor(pr.head.sha);
    // The console never merges a change the gates did not pass, even where GitHub would let an admin bypass.
    if (readiness.decision !== 'GO') throw new GitHubError(409, `Readiness is ${readiness.decision ?? readiness.status} for ${pr.head.sha.slice(0, 7)}: merge refused`);
    // Agent-written code is never merged without a human approval, whatever branch it targets.
    if (pr.head.ref.startsWith('agent/')) {
      const reviews = await gh.get(`/repos/{repo}/pulls/${n}/reviews?per_page=50`, { cacheable: false });
      if (!reviews.some((r) => r.state === 'APPROVED' && r.commit_id === pr.head.sha)) {
        throw new GitHubError(409, 'Agent-proposed code needs a human approval of this exact commit before merge');
      }
    }
    const result = await gh.put(`/repos/{repo}/pulls/${n}/merge`, {
      merge_method: 'squash', sha: pr.head.sha, commit_title: `${pr.title} (#${n})`,
    });
    return { message: `Merged #${n} into ${pr.base.ref}`, url: pr.html_url, sha: result.sha };
  },

  async close(n, { body }) {
    if (body?.trim()) await gh.post(`/repos/{repo}/issues/${n}/comments`, { body: body.trim() });
    const pr = await gh.patch(`/repos/{repo}/pulls/${n}`, { state: 'closed' });
    return { message: `Closed #${n} without merging`, url: pr.html_url };
  },

  async deployment(runId, { state: decision, comment }) {
    if (!['approved', 'rejected'].includes(decision)) throw new GitHubError(400, 'Unknown decision');
    const pending = await gh.get(`/repos/{repo}/actions/runs/${runId}/pending_deployments`, { cacheable: false });
    const ids = pending.filter((p) => p.current_user_can_approve).map((p) => p.environment.id);
    if (!ids.length) throw new GitHubError(409, 'Nothing is waiting for your approval on this run');
    await gh.post(`/repos/{repo}/actions/runs/${runId}/pending_deployments`, {
      environment_ids: ids, state: decision,
      comment: comment?.trim() || `${decision === 'approved' ? 'Approved' : 'Rejected'} in the Release Control Tower after reviewing the GO readiness packet.`,
    });
    return { message: `Production promotion ${decision}`, url: `https://github.com/${gh.repo}/actions/runs/${runId}` };
  },

  async nightly() {
    await gh.post('/repos/{repo}/actions/workflows/nightly-regression.yml/dispatches', { ref: 'main' });
    return { message: 'Nightly Regression started on main', url: `https://github.com/${gh.repo}/actions/workflows/nightly-regression.yml` };
  },
};

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw new GitHubError(413, 'Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  try {
    // Local-only console: refuse other Host names (DNS rebinding) and cross-site POSTs.
    if (!LOCAL_HOSTS.has(req.headers.host)) return send(res, 403, { error: 'This console only answers on localhost' });
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (!origin || !LOCAL_HOSTS.has(origin.replace(/^https?:\/\//, '')) || !req.headers['content-type']?.startsWith('application/json')) {
        return send(res, 403, { error: 'Cross-site request refused' });
      }
      const body = await readBody(req);
      let m;
      let result;
      if ((m = url.pathname.match(/^\/api\/pr\/(\d+)\/(review|merge|close)$/))) result = await actions[m[2]](Number(m[1]), body);
      else if ((m = url.pathname.match(/^\/api\/runs\/(\d+)\/deployment$/))) result = await actions.deployment(Number(m[1]), body);
      else if (url.pathname === '/api/nightly') result = await actions.nightly();
      else return send(res, 404, { error: 'Not found' });
      console.log(`${new Date().toISOString()}  ${me.login}  ${result.message}`);
      snapshot = null;
      return send(res, 200, { ...result, actor: me.login });
    }

    if (url.pathname === '/api/state') return send(res, 200, { ...(await state({ fresh: url.searchParams.has('fresh'), all: url.searchParams.has('all') })), rate: gh.rate() });
    const pr = url.pathname.match(/^\/api\/pr\/(\d+)$/);
    if (pr) return send(res, 200, await prDetail(Number(pr[1])));
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

    const file = normalize(join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
    const content = await readFile(file).catch(() => null);
    if (!content) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(content);
  } catch (err) {
    const status = err instanceof GitHubError ? (err.status >= 400 && err.status < 600 ? err.status : 502) : err instanceof SyntaxError ? 400 : 500;
    if (status >= 500) console.error(err);
    send(res, status, { error: err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Release Control Tower for ${gh.repo}, signed in as ${me.login}`);
  console.log(`Agent LLM: ${llm.provider}${llm.model ? ` / ${llm.model}` : ''}`);
  console.log(`Open http://localhost:${PORT}`);
});
