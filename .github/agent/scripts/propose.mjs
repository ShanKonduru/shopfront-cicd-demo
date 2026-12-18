// Guarded proposal step. Runs in a job that holds a write token but NEVER executes repository
// code: it only validates the agent's patch against .github/agent/policy.json, applies it with
// git, pushes a remediation branch, opens a PR, and dispatches the unchanged gates on that branch.
//
// env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, AGENT_STATUS,
//      RUN_ID, RUN_URL, WORKFLOW, WORKFLOW_FILE, MODE, HEAD_SHA, HEAD_BRANCH, BASE_BRANCH,
//      PR_NUMBER, FIX_BRANCH, TOKEN_KIND (github_token | app), OUTPUT_DIR
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const env = process.env;
const policy = JSON.parse(readFileSync('.github/agent/policy.json', 'utf8'));
const OUT = resolve(env.OUTPUT_DIR ?? 'agent-output');
const PATCH = `${OUT}/fix.patch`;
const triggerRunUrl = env.RUN_URL;
const triageRunUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim();
const gh = (...args) => sh('gh', args, { env: { ...env, GH_REPO: env.GITHUB_REPOSITORY } });
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

const audit = {
  triggeringRun: { workflow: env.WORKFLOW, runId: env.RUN_ID, url: triggerRunUrl, mode: env.MODE, commit: env.HEAD_SHA, branch: env.HEAD_BRANCH, pr: env.PR_NUMBER || null },
  triageRun: triageRunUrl,
  evidenceRead: [],
  agentStatus: env.AGENT_STATUS,
  diagnosis: null,
  guard: { checks: [], verdict: null },
  patch: null,
  proposal: null,
  rerun: null,
  outcome: null,
  recommendation: null,
};

const agentRun = readJson(`${OUT}/agent-result.json`);
audit.agent = agentRun
  ? { id: agentRun.agent, provider: agentRun.provider, model: agentRun.model, status: agentRun.status, reason: agentRun.reason,
      toolCalls: agentRun.toolCalls, usage: agentRun.usage, toolTranscript: (agentRun.transcript ?? []).filter((t) => t.type === 'tool_call').map((t) => `${t.ok ? 'ok' : 'refused'} ${t.name} ${JSON.stringify(t.args)}`.slice(0, 200)) }
  : null;
const agentLabel = audit.agent ? `\`${audit.agent.id}\` agent on ${audit.agent.provider} / ${audit.agent.model}` : 'remediation agent';

if (existsSync(`${OUT}/evidence-index.txt`)) {
  audit.evidenceRead = readFileSync(`${OUT}/evidence-index.txt`, 'utf8').split('\n').filter(Boolean);
}

function finish(outcome, recommendation) {
  audit.outcome = outcome;
  audit.recommendation = recommendation;
  writeFileSync('audit.json', `${JSON.stringify(audit, null, 2)}\n`);
  const icon = { proposed: '🛠️', human_action_required: '🧑‍🔧', agent_failure: '⚠️' }[outcome];
  const lines = [
    `## ${icon} Agent triage outcome: \`${outcome}\``,
    '',
    `Triggering run: [${env.WORKFLOW} ${env.RUN_ID}](${triggerRunUrl}) · mode \`${env.MODE}\` · commit \`${env.HEAD_SHA.slice(0, 7)}\` · ${agentLabel}`,
    '',
    `**Recommendation:** ${recommendation}`,
    '',
    '### Guardrail checks',
    ...audit.guard.checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`),
    '',
    audit.proposal ? `**Remediation PR:** ${audit.proposal.url}` : '',
    audit.rerun ? `**Re-verification:** ${audit.rerun}` : '',
    '',
    '<details><summary>Audit record (audit.json)</summary>',
    '',
    '```json',
    JSON.stringify(audit, null, 2),
    '```',
    '</details>',
    '',
  ];
  appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n'));
  if (outcome !== 'proposed') notifyHumans(outcome, recommendation);
  process.exit(outcome === 'agent_failure' ? 1 : 0);
}

function notifyHumans(outcome, recommendation) {
  const diagMd = existsSync(`${OUT}/diagnosis.md`) ? readFileSync(`${OUT}/diagnosis.md`, 'utf8') : '_No diagnosis was produced._';
  const title = outcome === 'agent_failure'
    ? '⚠️ Remediation agent could not run (agent/tooling failure) — human action required'
    : '🧑‍🔧 Agent triage: human action required';
  const body = [
    `### ${title}`,
    '',
    `The failed run [${env.WORKFLOW} ${env.RUN_ID}](${triggerRunUrl}) stays failed. No change was proposed.`,
    '',
    `**Why:** ${recommendation}`,
    '',
    '<details><summary>Agent diagnosis</summary>',
    '',
    diagMd,
    '</details>',
    '',
    `[Triage run and audit record](${triageRunUrl})`,
  ].join('\n');
  try {
    if (env.PR_NUMBER) gh('pr', 'comment', env.PR_NUMBER, '--body', body);
    else gh('issue', 'create', '--title', `${title}: ${env.WORKFLOW} on ${env.HEAD_BRANCH} (${env.HEAD_SHA.slice(0, 7)})`, '--body', body);
  } catch (err) {
    process.stderr.write(`could not notify: ${err.message}\n`);
  }
}

const check = (name, ok, detail = '') => { audit.guard.checks.push({ name, ok, detail }); return ok; };

// 1. Did the agent run and produce a diagnosis?
const diagnosis = readJson(`${OUT}/diagnosis.json`);
audit.diagnosis = diagnosis;
if (!check('agent ran and produced triage/diagnosis.json', env.AGENT_STATUS === 'success' && !!diagnosis,
  env.AGENT_STATUS !== 'success' ? `agent step: ${env.AGENT_STATUS}` : '')) {
  audit.guard.verdict = 'rejected';
  finish('agent_failure', 'The agent or its tooling failed. Treat the original failure manually; the pipeline remains failed.');
}

// 2. Is this a failure class the agent may fix?
const accepted = policy.acceptedClassifications.includes(diagnosis.classification);
check(`classification is fixable by policy (${diagnosis.classification}, confidence ${diagnosis.confidence})`, accepted && diagnosis.confidence !== 'low');
if (!accepted || diagnosis.confidence === 'low' || diagnosis.humanActionRequired) {
  audit.guard.verdict = 'escalated';
  finish('human_action_required', diagnosis.recommendation ?? `Agent classified the failure as ${diagnosis.classification}.`);
}

// 3. Validate the patch itself (paths, size, kind of change) — independent of what the agent claims.
const patchText = existsSync(PATCH) ? readFileSync(PATCH, 'utf8') : '';
if (!check('agent produced a code change', patchText.trim().length > 0)) {
  audit.guard.verdict = 'escalated';
  finish('human_action_required', 'Agent diagnosed a code defect but produced no patch.');
}
const numstat = sh('git', ['apply', '--numstat', PATCH]).split('\n').filter(Boolean).map((l) => {
  const [added, deleted, path] = l.split('\t');
  return { path, added: Number(added), deleted: Number(deleted), binary: added === '-' };
});
const summary = sh('git', ['apply', '--summary', PATCH]);
const files = numstat.map((f) => f.path);
const linesChanged = numstat.reduce((n, f) => n + (f.added || 0) + (f.deleted || 0), 0);
const protectedHits = files.filter((f) => policy.protectedPaths.some((p) => f === p || f.startsWith(p)));
const outside = files.filter((f) => !policy.allowedPaths.some((p) => f.startsWith(p)));
audit.patch = { files, linesChanged, sha256: createHash('sha256').update(patchText).digest('hex') };

let ok = true;
ok = check('no protected paths touched (tests, gates, workflows, scripts, package files)', protectedHits.length === 0, protectedHits.join(', ')) && ok;
ok = check(`only allowlisted application paths (${policy.allowedPaths.join(', ')})`, outside.length === 0, outside.join(', ')) && ok;
ok = check(`at most ${policy.limits.maxFilesChanged} files changed`, files.length <= policy.limits.maxFilesChanged, `${files.length} files`) && ok;
ok = check(`at most ${policy.limits.maxLinesChanged} lines changed`, linesChanged <= policy.limits.maxLinesChanged, `${linesChanged} lines`) && ok;
if (env.MODE === 'pr' && policy.limits.prScopeOnly !== false) {
  // PR mode: the fix belongs to the PR, so it may only touch files the PR itself changed.
  // The list comes from GitHub, not from the diagnose job (which ran the PR's code).
  const prFiles = env.PR_FILES_OVERRIDE
    ? env.PR_FILES_OVERRIDE.split(',')
    : gh('api', `repos/${env.GITHUB_REPOSITORY}/pulls/${env.PR_NUMBER}/files?per_page=100`, '--jq', '.[].filename').split('\n').filter(Boolean);
  const outOfScope = files.filter((f) => !prFiles.includes(f));
  ok = check('PR mode: only files this pull request already changes', outOfScope.length === 0,
    outOfScope.length ? `outside the PR: ${outOfScope.join(', ')}` : '') && ok;
}
ok = check('text edits only (no binary, create, delete, rename or mode changes)', !numstat.some((f) => f.binary) && !/(create|delete) mode|rename|mode change/.test(summary), summary) && ok;

sh('git', ['fetch', '--no-tags', 'origin', env.HEAD_SHA]);
sh('git', ['worktree', 'add', '--detach', 'fix-worktree', env.HEAD_SHA]);
try {
  sh('git', ['-C', 'fix-worktree', 'apply', '--check', PATCH]);
  check(`patch applies cleanly to ${env.HEAD_SHA.slice(0, 7)}`, true);
} catch (err) {
  ok = check(`patch applies cleanly to ${env.HEAD_SHA.slice(0, 7)}`, false, err.message.split('\n')[0]) && false;
}
if (!ok) {
  audit.guard.verdict = 'rejected';
  finish('human_action_required', 'The agent\'s proposed change violated the remediation policy and was rejected. Nothing was pushed.');
}
audit.guard.verdict = 'accepted';
if (env.DRY_RUN === '1') finish('proposed', 'DRY RUN: patch accepted by the guard; nothing was committed or pushed.');

// 4. Commit to a remediation branch and open a PR. The agent identity can propose; it cannot merge.
const shortTitle = (diagnosis.title ?? diagnosis.rootCause.split(/\.\s|\n/)[0]).slice(0, 90);
const title = `Agent fix: ${shortTitle}`;
sh('git', ['-C', 'fix-worktree', 'apply', '--index', PATCH]);
sh('git', ['-C', 'fix-worktree', '-c', 'user.name=ci-remediation-agent', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
  'commit', '-m', title, '-m', diagnosis.fixSummary ?? '', '-m',
  `Triggered-by: ${triggerRunUrl}\nTriage-run: ${triageRunUrl}\nAgent: ${audit.agent?.id ?? 'unknown'} (${audit.agent?.provider ?? '?'}/${audit.agent?.model ?? '?'})\nClassification: ${diagnosis.classification} (${diagnosis.confidence})`]);
sh('git', ['-C', 'fix-worktree', 'push', 'origin', `HEAD:refs/heads/${env.FIX_BRANCH}`]);

const diagMd = existsSync(`${OUT}/diagnosis.md`) ? readFileSync(`${OUT}/diagnosis.md`, 'utf8') : diagnosis.rootCause;
const body = [
  `> 🤖 **Proposed by the ${agentLabel}** for failed run [${env.WORKFLOW} ${env.RUN_ID}](${triggerRunUrl}).`,
  `> The agent cannot approve or merge this PR. A human reviewer decides.`,
  '',
  diagMd,
  '',
  '### Guardrail checks (enforced by the pipeline, not the agent)',
  ...audit.guard.checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`),
  '',
  `**Files changed:** ${files.map((f) => `\`${f}\``).join(', ')} (${linesChanged} lines) · **Protected paths touched:** none`,
  '',
  `### Re-verification`,
  `The **unchanged** \`${env.WORKFLOW_FILE}\` gates re-run on this branch. Their readiness result is posted below as a comment.`,
  '',
  `<sub>Audit record: [triage run](${triageRunUrl}) · patch sha256 \`${audit.patch.sha256.slice(0, 16)}\`</sub>`,
].join('\n');
writeFileSync('pr-body.md', body);
const base = env.MODE === 'pr' ? env.HEAD_BRANCH : env.BASE_BRANCH;
const prUrl = gh('pr', 'create', '--base', base, '--head', env.FIX_BRANCH, '--title', `🤖 ${title}`, '--body-file', 'pr-body.md');
audit.proposal = { branch: env.FIX_BRANCH, base, url: prUrl };

// 5. Re-run the same gates on the remediation branch.
// A PR opened with the default GITHUB_TOKEN does not trigger pull_request workflows, so dispatch explicitly.
if (env.MODE !== 'pr' || env.TOKEN_KIND !== 'app') {
  gh('workflow', 'run', env.WORKFLOW_FILE, '--ref', env.FIX_BRANCH);
  audit.rerun = `dispatched \`${env.WORKFLOW_FILE}\` on \`${env.FIX_BRANCH}\` (same workflow, same gates, same policy)`;
} else {
  audit.rerun = `\`${env.WORKFLOW_FILE}\` runs on the remediation PR via the pull_request trigger`;
}

if (env.PR_NUMBER) {
  gh('pr', 'comment', env.PR_NUMBER, '--body', [
    `### 🤖 Agent diagnosis for the failed checks`,
    '',
    `**Root cause:** ${diagnosis.rootCause}`,
    '',
    `**Proposed fix:** ${prUrl} (into \`${base}\`; ${files.map((f) => `\`${f}\``).join(', ')})`,
    '',
    `The same gates are re-running on the fix. Tests, gates and thresholds were not modified. Merge requires human review.`,
    '',
    `<sub>[Triage run + audit record](${triageRunUrl})</sub>`,
  ].join('\n'));
}

finish('proposed', diagnosis.recommendation ?? 'Review the remediation PR and its gate results before merging.');
