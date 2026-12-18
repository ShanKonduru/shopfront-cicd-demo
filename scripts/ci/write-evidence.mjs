// Turn a gate's raw report into a normalized evidence record (evidence/<gate>.json),
// print it to the job summary, and exit non-zero if the gate failed.
//
// usage: node scripts/ci/write-evidence.mjs --gate <name> --outcome <success|failure|...>
//          [--report reports/x.json] [--deploy reports/deploy.json] [--build dist/build-info.json]
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    gate: { type: 'string' },
    outcome: { type: 'string', default: 'unknown' },
    report: { type: 'string' },
    deploy: { type: 'string' },
    build: { type: 'string' },
  },
});

const readJson = (path) => (path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const policy = readJson('gates/policy.json');
const report = readJson(args.report);
const deploy = readJson(args.deploy);
const build = readJson(args.build);
const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_JOB } = process.env;
const runUrl = GITHUB_RUN_ID ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : null;

const reasons = [];
const evidence = {
  gate: args.gate,
  status: 'fail',
  stepOutcome: args.outcome,
  recordedAt: new Date().toISOString(),
  job: GITHUB_JOB ?? 'local',
  runId: GITHUB_RUN_ID ?? 'local',
  runAttempt: GITHUB_RUN_ATTEMPT ?? '1',
  runUrl,
  artifactName: `evidence-${args.gate}`,
};

if (args.outcome !== 'success') reasons.push(`gate step outcome was "${args.outcome}"`);

if (report?.summary && 'total' in report.summary) {
  evidence.tests = report.summary;
  evidence.failures = report.tests.filter((t) => t.status === 'failed').slice(0, 20);
  if (report.summary.total === 0) reasons.push('no tests were executed');
  if (report.summary.failed > 0) reasons.push(`${report.summary.failed} of ${report.summary.total} tests failed`);
} else if (args.report && !report && args.gate !== 'build') {
  reasons.push(`report ${args.report} was not produced`);
}

if (args.gate === 'unit') {
  const min = policy.coverage;
  evidence.coverage = report?.coverage ?? null;
  evidence.coverageThreshold = min;
  if (!report?.coverage) reasons.push('coverage was not measured');
  else {
    if (report.coverage.linePercent < min.minLinePercent) reasons.push(`line coverage ${report.coverage.linePercent}% < ${min.minLinePercent}%`);
    if (report.coverage.branchPercent < min.minBranchPercent) reasons.push(`branch coverage ${report.coverage.branchPercent}% < ${min.minBranchPercent}%`);
  }
}

if (args.gate === 'static' && report) {
  evidence.findings = report.summary;
  evidence.limits = report.limits;
  evidence.topFindings = report.findings.slice(0, 20);
  if (!report.passed) reasons.push(`static findings exceed limits (${report.summary.critical} critical, ${report.summary.high} high)`);
}

if (build) {
  evidence.artifact = { name: build.artifact, sha256: build.sha256, version: build.version, commit: build.commit };
}
if (deploy) {
  evidence.environment = { id: deploy.environmentId, name: deploy.environment, health: deploy.health };
  evidence.artifact = { name: deploy.artifact, sha256: deploy.sha256, version: deploy.health?.version };
} else if (['smoke', 'regression-core', 'regression-extended'].includes(args.gate)) {
  reasons.push('no deployment record: the environment was not deployed');
}

evidence.status = reasons.length === 0 ? 'pass' : 'fail';
evidence.reasons = reasons;

mkdirSync('evidence', { recursive: true });
writeFileSync(`evidence/${args.gate}.json`, `${JSON.stringify(evidence, null, 2)}\n`);

// Human-readable job summary
const lines = [`### Gate: \`${args.gate}\` — ${evidence.status === 'pass' ? '✅ PASS' : '❌ FAIL'}`, ''];
if (evidence.tests) lines.push(`Tests: **${evidence.tests.passed} passed**, ${evidence.tests.failed} failed, ${evidence.tests.skipped} skipped (of ${evidence.tests.total})`);
if (evidence.coverage) lines.push(`Coverage: lines **${evidence.coverage.linePercent}%** (min ${policy.coverage.minLinePercent}%), branches **${evidence.coverage.branchPercent}%** (min ${policy.coverage.minBranchPercent}%)`);
if (evidence.findings) lines.push(`Findings: ${evidence.findings.critical} critical, ${evidence.findings.high} high, ${evidence.findings.medium} medium, ${evidence.findings.low} low`);
if (evidence.environment) lines.push(`Environment: \`${evidence.environment.id}\``);
if (evidence.artifact) lines.push(`Artifact: \`${evidence.artifact.name}\` sha256:\`${evidence.artifact.sha256?.slice(0, 16)}…\``);
for (const r of reasons) lines.push(`- ❌ ${r}`);
if (evidence.failures?.length) {
  lines.push('', '<details open><summary>Failed tests</summary>', '');
  for (const f of evidence.failures) lines.push(`**${f.name}** (\`${f.file}\`)`, '```', f.failure, '```');
  lines.push('</details>');
}
const text = `${lines.join('\n')}\n`;
process.stdout.write(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);

process.exit(evidence.status === 'pass' ? 0 : 1);
