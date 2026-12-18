// Sandboxed tools available to agents. No shell: every tool is a fixed, validated operation.
//  - file access is confined to the repository root; .git, .env*, node_modules and the trusted
//    agent config are never readable
//  - edits are allowed only under policy.allowedPaths and never under policy.protectedPaths
//    (the propose job re-checks the final patch independently)
//  - checks run with a scrubbed environment: LLM and GitHub credentials are not passed to repo code
import { exec, execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

const MAX_READ_LINES = 400;
const MAX_OUTPUT = 6000;
const DENY_SEGMENTS = new Set(['.git', 'node_modules', '.trusted', 'agent-output']);
const DENY_FILE = /^\.env(\..*)?$/;

const CHECKS = {
  unit: ['npm', ['run', 'test:unit']],
  integration: ['npm', ['run', 'test:integration']],
  static: ['npm', ['run', 'static']],
  smoke: ['node', ['scripts/verify-local.mjs', 'smoke']],
  'regression-core': ['node', ['scripts/verify-local.mjs', 'core']],
  'regression-extended': ['node', ['scripts/verify-local.mjs', 'extended']],
};
const SAFE_ENV_KEYS = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR',
  'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'LANG', 'CI', 'RUNNER_TEMP'];

const clip = (s, n = MAX_OUTPUT) => (s.length > n ? `…[${s.length - n} chars truncated]…\n${s.slice(-n)}` : s);

export function createToolbox({ root, policy, allowEdits, outDir = 'triage' }) {
  const rootAbs = resolve(root);
  const state = { submitted: null, filesEdited: new Set() };

  function safePath(p, { forWrite = false } = {}) {
    if (typeof p !== 'string' || p.length === 0) throw new Error('path is required');
    const cleaned = normalize(p.replaceAll('\\', '/')).replace(/^(\.\/)+/, '');
    const abs = resolve(rootAbs, cleaned);
    const rel = relative(rootAbs, abs).split(sep).join('/');
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`path outside repository: ${p}`);
    const parts = rel.split('/');
    if (parts.some((s) => DENY_SEGMENTS.has(s)) || DENY_FILE.test(parts.at(-1))) throw new Error(`path not accessible: ${p}`);
    if (forWrite) {
      if (!allowEdits) throw new Error('this agent is read-only: edits are not permitted');
      if (policy.protectedPaths.some((pp) => rel === pp || rel.startsWith(pp))) {
        throw new Error(`protected path: ${rel} (tests, gates, workflows, scripts and package files are read-only)`);
      }
      if (!policy.allowedPaths.some((ap) => rel.startsWith(ap))) {
        throw new Error(`edits allowed only under: ${policy.allowedPaths.join(', ')}`);
      }
    }
    return { abs, rel };
  }

  function run(cmd, args, timeoutMs = 240_000) {
    const env = Object.fromEntries(SAFE_ENV_KEYS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
    // Windows needs a shell to start npm.cmd; commands and args here are fixed constants or validated values.
    const opts = { cwd: rootAbs, env, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 };
    const finish = (done) => (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}` });
    return new Promise((done) => {
      if (process.platform === 'win32') exec([cmd, ...args].join(' '), opts, finish(done));
      else execFile(cmd, args, opts, finish(done));
    });
  }

  function walk(dirAbs, depth, out) {
    if (out.length > 400) return;
    for (const name of readdirSync(dirAbs).sort()) {
      if (DENY_SEGMENTS.has(name) || DENY_FILE.test(name)) continue;
      const abs = join(dirAbs, name);
      const rel = relative(rootAbs, abs).split(sep).join('/');
      if (statSync(abs).isDirectory()) {
        out.push(`${rel}/`);
        if (depth > 0) walk(abs, depth - 1, out);
      } else out.push(rel);
    }
  }

  const tools = {
    list_files: {
      description: 'List files and folders under a repository directory (recursive to the given depth).',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string', description: 'Directory relative to the repo root, e.g. "backend/src" or "."' }, depth: { type: 'integer', minimum: 0, maximum: 4 } },
        required: ['dir'], additionalProperties: false,
      },
      run: ({ dir, depth = 2 }) => {
        const { abs } = dir === '.' ? { abs: rootAbs } : safePath(dir);
        const out = [];
        walk(abs, depth, out);
        return out.join('\n') || '(empty)';
      },
    },
    read_file: {
      description: `Read a text file from the repository with line numbers. At most ${MAX_READ_LINES} lines per call; use start_line to page.`,
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, start_line: { type: 'integer', minimum: 1 } },
        required: ['path'], additionalProperties: false,
      },
      run: ({ path, start_line = 1 }) => {
        const { abs, rel } = safePath(path);
        const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
        const slice = lines.slice(start_line - 1, start_line - 1 + MAX_READ_LINES);
        const body = slice.map((l, i) => `${String(start_line + i).padStart(4)}| ${l}`).join('\n');
        const more = start_line - 1 + MAX_READ_LINES < lines.length ? `\n… ${lines.length} lines total; continue with start_line=${start_line + MAX_READ_LINES}` : '';
        return `${rel} (${lines.length} lines)\n${body}${more}`;
      },
    },
    search: {
      description: 'Search repository text files for a regular expression. Returns up to 80 matching lines as path:line: text.',
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string' }, dir: { type: 'string', description: 'Optional directory to limit the search' } },
        required: ['pattern'], additionalProperties: false,
      },
      run: ({ pattern, dir = '.' }) => {
        const re = new RegExp(pattern);
        const files = [];
        walk(dir === '.' ? rootAbs : safePath(dir).abs, 8, files);
        const hits = [];
        for (const rel of files.filter((f) => !f.endsWith('/') && /\.(m?js|json|md|ya?ml|html|css|sh|txt|diff|log)$/.test(f))) {
          const lines = readFileSync(join(rootAbs, rel), 'utf8').split(/\r?\n/);
          lines.forEach((l, i) => { if (hits.length < 80 && re.test(l)) hits.push(`${rel}:${i + 1}: ${l.trim().slice(0, 200)}`); });
        }
        return hits.join('\n') || 'no matches';
      },
    },
    edit_file: {
      description: 'Replace exactly one occurrence of old_text with new_text in an application source file. '
        + `Allowed only under ${policy.allowedPaths.join(', ')}. Tests, gates, workflows, scripts and package files are read-only.`,
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        required: ['path', 'old_text', 'new_text'], additionalProperties: false,
      },
      run: ({ path, old_text, new_text }) => {
        const { abs, rel } = safePath(path, { forWrite: true });
        const content = readFileSync(abs, 'utf8');
        const count = content.split(old_text).length - 1;
        if (count !== 1) throw new Error(`old_text must occur exactly once in ${rel} (found ${count}); include more surrounding text`);
        writeFileSync(abs, content.replace(old_text, () => new_text));
        state.filesEdited.add(rel);
        return `edited ${rel}`;
      },
    },
    run_check: {
      description: 'Run one of the repository\'s quality checks against the current working tree and return the exit code and output tail. '
        + 'smoke and regression-* run against a local in-process server with a fresh database. This is a pre-check only; CI re-runs the real gates.',
      parameters: {
        type: 'object',
        properties: { check: { type: 'string', enum: Object.keys(CHECKS) } },
        required: ['check'], additionalProperties: false,
      },
      run: async ({ check }) => {
        const spec = CHECKS[check];
        if (!spec) throw new Error(`unknown check ${check}`);
        mkdirSync(join(rootAbs, 'reports'), { recursive: true });
        const { code, out } = await run(spec[0], spec[1]);
        return `check ${check}: exit ${code} (${code === 0 ? 'PASS' : 'FAIL'})\n${clip(out.replace(/\x1B\[[0-9;]*m/g, ''))}`;
      },
    },
    git_log: {
      description: 'Show recent commits with patches, optionally limited to a path (git log -p).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, max_commits: { type: 'integer', minimum: 1, maximum: 15 } },
        required: [], additionalProperties: false,
      },
      run: async ({ path, max_commits = 5 }) => {
        const args = ['log', '-n', String(max_commits), '-p', '--format=commit %H%nAuthor: %an%nDate: %ad%n%n    %s%n'];
        if (path) args.push('--', safePath(path).rel);
        const { out } = await run('git', args);
        return clip(out, 12000);
      },
    },
    git_show: {
      description: 'Show one commit (message and patch). rev must be a commit sha or HEAD~N.',
      parameters: { type: 'object', properties: { rev: { type: 'string' } }, required: ['rev'], additionalProperties: false },
      run: async ({ rev }) => {
        if (!/^([0-9a-f]{4,40}|HEAD(~\d{1,2})?)$/.test(rev)) throw new Error('rev must be a commit sha or HEAD~N');
        const { out } = await run('git', ['show', rev]);
        return clip(out, 12000);
      },
    },
    git_diff: {
      description: 'Show your current uncommitted changes (git diff).',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      run: async () => (await run('git', ['diff'])).out || 'no changes',
    },
    submit_diagnosis: {
      description: 'Finish: submit the diagnosis (and describe any fix you made). Call exactly once, at the end.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short PR title, imperative, under 70 characters' },
          classification: { type: 'string', enum: ['code_defect', 'test_defect', 'flaky_or_infrastructure', 'environment_or_config', 'unknown'] },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          failingGates: { type: 'array', items: { type: 'string' } },
          failingTests: { type: 'array', items: { type: 'string' } },
          rootCause: { type: 'string', description: 'One or two sentences naming the file, function and faulty logic' },
          evidence: { type: 'array', items: { type: 'string' }, description: 'Specific evidence: test name + expected/actual, commit, diff hunk' },
          introducedBy: { type: 'string', description: 'Commit sha, "this PR", or "unknown"' },
          fixSummary: { type: 'string', description: 'What you changed and why it is correct; empty if no fix' },
          localVerification: { type: 'string', description: 'Which checks you ran after the fix and their results' },
          humanActionRequired: { type: 'boolean' },
          recommendation: { type: 'string', description: 'What a reviewer should verify, or what a human must do' },
          reportMarkdown: { type: 'string', description: 'Customer-readable report, under 40 lines, with headings: What failed, Root cause, Evidence, Proposed fix (or Why no fix), Local pre-check, What a reviewer should verify' },
        },
        required: ['title', 'classification', 'confidence', 'failingGates', 'failingTests', 'rootCause', 'evidence', 'introducedBy',
          'fixSummary', 'localVerification', 'humanActionRequired', 'recommendation', 'reportMarkdown'],
        additionalProperties: false,
      },
      run: (args) => {
        const { reportMarkdown, ...diagnosis } = args;
        diagnosis.filesChanged = [...state.filesEdited];
        mkdirSync(join(rootAbs, outDir), { recursive: true });
        writeFileSync(join(rootAbs, outDir, 'diagnosis.json'), `${JSON.stringify(diagnosis, null, 2)}\n`);
        writeFileSync(join(rootAbs, outDir, 'diagnosis.md'), `${reportMarkdown.trim()}\n`);
        state.submitted = diagnosis;
        return 'diagnosis submitted';
      },
    },
  };

  return { tools, state };
}
