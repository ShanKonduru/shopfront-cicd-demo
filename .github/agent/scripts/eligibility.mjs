// Decide whether a failed run may be routed to the remediation agent.
// Runs from the trusted default-branch checkout. Reads the workflow_run event payload.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const policy = JSON.parse(readFileSync('.github/agent/policy.json', 'utf8'));
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const run = event.workflow_run;
const repo = process.env.GITHUB_REPOSITORY;

const out = {
  run_id: String(run.id),
  run_url: run.html_url,
  run_attempt: String(run.run_attempt),
  workflow: run.name,
  event: run.event,
  head_sha: run.head_sha,
  head_branch: run.head_branch,
  pr_number: run.pull_requests?.[0]?.number ? String(run.pull_requests[0].number) : '',
  base_branch: run.pull_requests?.[0]?.base?.ref ?? '',
  mode: policy.triggerWorkflows[run.name]?.mode ?? '',
  workflow_file: policy.triggerWorkflows[run.name]?.workflowFile ?? '',
  agent: policy.triggerWorkflows[run.name]?.agent ?? '',
  fix_branch: `${policy.remediationBranchPrefix}${run.id}`,
};

function branchExists(name) {
  try {
    execFileSync('gh', ['api', `repos/${repo}/branches/${encodeURIComponent(name)}`, '--silent'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const checks = [
  ['agent enabled by policy', policy.enabled === true],
  ['run concluded with failure', run.conclusion === 'failure'],
  [`workflow "${run.name}" is routed to the agent`, Boolean(out.mode)],
  [`trusted event (${run.event})`, policy.trustedEvents.includes(run.event)],
  ['run comes from this repository, not a fork', run.head_repository?.full_name === repo],
  [`branch "${run.head_branch}" is not an agent remediation branch (loop guard)`,
    !policy.ignoreBranchPrefixes.some((p) => run.head_branch?.startsWith(p))],
  ['PR-mode run has an associated pull request', out.mode !== 'pr' || run.event !== 'pull_request' || Boolean(out.pr_number)],
  [`not already handled (no ${out.fix_branch} branch)`, !branchExists(out.fix_branch)],
];

// A PR-mode run without a PR (e.g. manual dispatch on a branch) is handled like a pipeline failure on that branch.
if (out.mode === 'pr' && !out.pr_number) out.mode = 'pipeline';
if (!out.base_branch) out.base_branch = out.head_branch;

const failed = checks.filter(([, ok]) => !ok);
out.eligible = failed.length === 0 ? 'true' : 'false';
out.reason = failed.length ? failed.map(([name]) => name).join('; ') : 'eligible';

const summary = [
  `## Agent triage eligibility: ${out.eligible === 'true' ? '✅ routed to agent' : '⏭️ not routed'}`,
  '',
  `Failed run: [${run.name} #${run.run_number}](${run.html_url}) · event \`${run.event}\` · branch \`${run.head_branch}\` · commit \`${run.head_sha.slice(0, 7)}\``,
  '',
  ...checks.map(([name, ok]) => `- ${ok ? '✅' : '❌'} ${name}`),
  '',
].join('\n');
process.stdout.write(summary);
appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
