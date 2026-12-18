// Builds the control tower's view model from GitHub runs, jobs, PRs and pending deployments.
// A "journey" is one change moving through the pipeline: a pull request (human or agent-proposed),
// or a pipeline run on a branch with no PR (nightly regression, release).

const GATE_JOBS = [
  ['build', 'Build (3 tiers)'],
  ['static', 'Static & security checks'],
  ['unit', 'Unit tests + coverage'],
  ['integration', 'API contract & DB integration'],
  ['smoke', 'Deploy dev + smoke'],
  ['regression-core', 'Regression (core pack)'],
  ['regression-extended', 'Regression (extended tax pack)'],
];
const READINESS_JOB = 'Release readiness (GO/NO-GO)';
const PROMOTE_JOB = 'Promote to production (human approval)';
const GATED_WORKFLOWS = ['PR Validation', 'Nightly Regression', 'Release'];
const AGENT_PREFIX = 'agent/fix-run-';

const jobStatus = (job) => {
  if (!job) return 'pending';
  if (job.status !== 'completed') return job.status === 'waiting' ? 'waiting' : 'running';
  return { success: 'passed', failure: 'failed', skipped: 'skipped', cancelled: 'cancelled' }[job.conclusion] ?? job.conclusion;
};
const findJob = (jobs, name) => jobs.find((j) => j.name === name || j.name.endsWith(` / ${name}`));

export function gateStages(run, jobs) {
  if (!run) return [];
  const stages = GATE_JOBS.map(([id, name]) => ({ id, label: name, status: jobStatus(findJob(jobs, name)), url: findJob(jobs, name)?.html_url }))
    .filter((s) => !(s.id === 'regression-extended' && s.status === 'skipped'));
  const readiness = findJob(jobs, READINESS_JOB);
  const decision = readiness?.status === 'completed' ? (readiness.conclusion === 'success' ? 'GO' : 'NO-GO') : null;
  stages.push({ id: 'readiness', label: 'Readiness', status: decision ? (decision === 'GO' ? 'passed' : 'failed') : jobStatus(readiness), decision, url: readiness?.html_url ?? run.html_url });
  return stages;
}

function runSummary(run) {
  return run && { id: run.id, workflow: run.name, event: run.event, status: run.status, conclusion: run.conclusion, url: run.html_url, branch: run.head_branch, sha: run.head_sha, updatedAt: run.updated_at, number: run.run_number };
}

// Agent triage runs are triggered by workflow_run; they don't name the run they handle, so match
// a failed run to the first triage run that started shortly after it completed.
function triageFor(run, triageRuns) {
  if (!run || run.conclusion !== 'failure') return null;
  const done = Date.parse(run.updated_at);
  return triageRuns
    .filter((t) => Date.parse(t.created_at) >= done - 60_000 && Date.parse(t.created_at) <= done + 10 * 60_000)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] ?? null;
}

function agentStages(failedRun, triageRuns, agentPrs, rerunsBySha, jobsByRun) {
  if (!failedRun || failedRun.conclusion !== 'failure') return [];
  const proposal = agentPrs.find((p) => p.head.ref === `${AGENT_PREFIX}${failedRun.id}`);
  const triage = triageFor(failedRun, triageRuns);
  const stages = [];
  if (proposal) {
    stages.push({ id: 'agent', label: 'Agent diagnosis', status: 'passed', url: triage?.html_url ?? proposal.html_url });
    stages.push({ id: 'proposal', label: `Fix proposed #${proposal.number}`, status: 'passed', url: proposal.html_url, pr: proposal.number });
    const rerun = latest(rerunsBySha.get(proposal.head.sha));
    const rerunStages = rerun ? gateStages(rerun, jobsByRun.get(rerun.id) ?? []) : [];
    const verdict = rerunStages.at(-1);
    stages.push({
      id: 'rerun', label: verdict?.decision ? (verdict.decision === 'GO' ? 'Re-run: FIXED' : 'Re-run: still failing') : 'Re-run gates',
      status: verdict?.decision ? verdict.status : rerun ? 'running' : 'pending', url: rerun?.html_url,
    });
  } else if (triage) {
    const running = triage.status !== 'completed';
    stages.push({
      id: 'agent', label: running ? 'Agent diagnosing' : triage.conclusion === 'success' ? 'Agent: human action' : 'Agent failed',
      status: running ? 'running' : triage.conclusion === 'success' ? 'waiting' : 'failed', url: triage.html_url,
    });
  } else {
    stages.push({ id: 'agent', label: 'Agent triage', status: 'pending' });
  }
  return stages;
}

function latest(runs = []) {
  return [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}

export function buildState({ runs, jobsByRun, prs, reviewsByPr, pendingByRun, me, repo, llm, since = 0 }) {
  const triageRuns = runs.filter((r) => r.name === 'Agent Triage');
  // A completed run with no jobs never ran (e.g. a held pull_request run on a bot-opened PR that GitHub later failed): ignore it.
  const ranNothing = (r) => r.status === 'completed' && jobsByRun.has(r.id) && jobsByRun.get(r.id).length === 0;
  // Runs GitHub held for approval (e.g. pull_request events from a bot PR) have no jobs: ignore them.
  const gated = runs.filter((r) => GATED_WORKFLOWS.includes(r.name) && r.conclusion !== 'action_required' && !ranNothing(r));
  const rerunsBySha = new Map();
  for (const r of gated) rerunsBySha.set(r.head_sha, [...(rerunsBySha.get(r.head_sha) ?? []), r]);
  const agentPrs = prs.filter((p) => p.head.ref.startsWith(AGENT_PREFIX));
  const journeys = [];
  const decisions = [];
  const prShas = new Set();

  for (const pr of prs) {
    prShas.add(pr.head.sha);
    const isAgent = pr.head.ref.startsWith(AGENT_PREFIX);
    const run = latest(rerunsBySha.get(pr.head.sha));
    if (pr.state === 'closed' && !pr.merged_at && !run) continue; // abandoned PR with no run left to show
    const jobs = run ? jobsByRun.get(run.id) ?? [] : [];
    const gates = gateStages(run, jobs);
    const decision = gates.at(-1)?.decision ?? null;
    const reviews = reviewsByPr.get(pr.number) ?? [];
    // Each reviewer's latest approve / request-changes decision counts (comments don't change it).
    const verdicts = new Map();
    for (const r of reviews) if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) verdicts.set(r.user.login, r.state);
    const approvedBy = [...verdicts].filter(([, v]) => v === 'APPROVED').map(([u]) => u);
    const changesBy = [...verdicts].filter(([, v]) => v === 'CHANGES_REQUESTED').map(([u]) => u);
    const merged = !!pr.merged_at;
    const stages = [
      { id: 'commit', label: isAgent ? 'Agent commit' : 'Commit + PR', status: 'passed', url: pr.html_url },
      ...gates,
      ...(isAgent ? [] : agentStages(run, triageRuns, agentPrs, rerunsBySha, jobsByRun)),
      {
        id: 'review', label: approvedBy.length ? `Approved: ${approvedBy.join(', ')}` : changesBy.length ? 'Changes requested' : 'Human review',
        status: approvedBy.length ? 'passed' : changesBy.length ? 'failed' : pr.state === 'open' ? 'waiting' : 'skipped', url: `${pr.html_url}/files`,
      },
      { id: 'merge', label: merged ? 'Merged' : pr.state === 'closed' ? 'Closed' : 'Merge', status: merged ? 'passed' : pr.state === 'closed' ? 'cancelled' : 'pending', url: pr.html_url },
    ];
    journeys.push({
      key: `pr-${pr.number}`, kind: isAgent ? 'agent-pr' : 'pr', title: pr.title, number: pr.number, url: pr.html_url,
      author: pr.user.login, branch: pr.head.ref, base: pr.base.ref, state: merged ? 'merged' : pr.state,
      decision, updatedAt: pr.updated_at, run: runSummary(run), stages,
    });
    if (pr.state === 'open') {
      const ownPr = pr.user.login === me.login;
      if (changesBy.length) {
        decisions.push({ type: 'wait', pr: pr.number, title: pr.title, isAgent, text: `Changes requested by ${changesBy.join(', ')}: waiting for a new revision` });
      } else if (!approvedBy.includes(me.login) && !ownPr && decision === 'GO') {
        decisions.push({ type: 'review', pr: pr.number, title: pr.title, isAgent, decision, text: isAgent ? 'Review the agent\'s proposed fix' : 'Review pull request' });
      } else if (approvedBy.length && decision === 'GO') {
        decisions.push({ type: 'merge', pr: pr.number, title: pr.title, isAgent, decision, text: 'Approved and GO: ready to merge' });
      } else if (isAgent && !decision) {
        decisions.push({ type: 'wait', pr: pr.number, title: pr.title, isAgent, text: 'Agent fix: waiting for the gates to re-run' });
      }
    }
  }

  // Pipeline runs with no PR (nightly regression, release) on branches.
  const pipelineRuns = gated.filter((r) => r.event !== 'pull_request' && !prShas.has(r.head_sha) && !r.head_branch.startsWith('agent/'));
  for (const run of pipelineRuns.slice(0, 6)) {
    const jobs = jobsByRun.get(run.id) ?? [];
    const gates = gateStages(run, jobs);
    const stages = [
      { id: 'trigger', label: run.event === 'schedule' ? 'Scheduled run' : run.event === 'push' ? `Push to ${run.head_branch}` : 'Started on cue', status: 'passed', url: run.html_url },
      ...gates,
    ];
    if (run.name === 'Nightly Regression') stages.push(...agentStages(run, triageRuns, agentPrs, rerunsBySha, jobsByRun));
    if (run.name === 'Release') {
      const promote = findJob(jobs, PROMOTE_JOB);
      const pending = pendingByRun.get(run.id) ?? [];
      const status = pending.length ? 'waiting' : jobStatus(promote);
      stages.push({ id: 'production', label: pending.length ? 'Production: awaiting approval' : status === 'passed' ? 'Deployed to production-demo' : status === 'skipped' ? 'Production: blocked (NO-GO)' : 'Production', status, url: promote?.html_url ?? run.html_url });
      for (const p of pending) {
        decisions.push({ type: 'deployment', runId: run.id, environmentId: p.environment.id, environment: p.environment.name, canApprove: p.current_user_can_approve, title: `${run.name} #${run.run_number} on ${run.head_branch}`, decision: gates.at(-1)?.decision, text: `Approve promotion to ${p.environment.name}` });
      }
    }
    journeys.push({
      key: `run-${run.id}`, kind: run.name === 'Release' ? 'release' : 'pipeline', title: `${run.name} #${run.run_number}`, url: run.html_url,
      branch: run.head_branch, sha: run.head_sha, event: run.event, decision: gates.at(-1)?.decision ?? null, updatedAt: run.updated_at,
      state: run.status === 'completed' ? run.conclusion : run.status, run: runSummary(run), stages,
    });
  }

  journeys.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  // Show open PRs, the latest release and anything active since the console started (older history is in GitHub).
  const latestRelease = journeys.find((j) => j.kind === 'release');
  const shown = journeys.filter((j) => j.state === 'open' || j === latestRelease || Date.parse(j.updatedAt) >= since);
  journeys.length = 0;
  journeys.push(...shown);
  return { repo, me: { login: me.login, avatar: me.avatar_url }, llm, decisions, journeys: journeys.slice(0, 10), since: since ? new Date(since).toISOString() : null, generatedAt: new Date().toISOString() };
}
