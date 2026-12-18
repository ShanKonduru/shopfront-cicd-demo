// Release-readiness evaluation: aggregate gate evidence against the fixed policy
// in gates/policy.json and produce an explicit GO / NO-GO decision with reasons.
//
// usage: node scripts/ci/readiness.mjs --profile <pr|nightly|release> --evidence-dir evidence
//          --expected-sha <commit> [--out readiness]
// writes: <out>/readiness.json, <out>/readiness.md; sets `decision` output; exit 1 on NO-GO.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    profile: { type: 'string' },
    'evidence-dir': { type: 'string', default: 'evidence' },
    'expected-sha': { type: 'string' },
    out: { type: 'string', default: 'readiness' },
  },
});

const fingerprint = (path) =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12) : 'missing';

const policy = JSON.parse(readFileSync('gates/policy.json', 'utf8'));
const profile = policy.profiles[args.profile];
if (!profile) {
  process.stderr.write(`unknown profile ${args.profile}\n`);
  process.exit(2);
}

// Load evidence files (each artifact evidence-<gate> unpacks to <dir>/<gate>.json or <dir>/evidence-<gate>/<gate>.json)
const evidence = {};
function collect(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (entry.name.endsWith('.json')) {
      const record = JSON.parse(readFileSync(path, 'utf8'));
      if (record.gate) evidence[record.gate] = record;
    }
  }
}
collect(args['evidence-dir']);

const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
const runUrl = GITHUB_RUN_ID ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : null;
const link = (gate) => (evidence[gate]?.runUrl ? `[evidence-${gate}](${evidence[gate].runUrl})` : `evidence-${gate}`);

const conditions = [];
const add = (id, title, ok, detail, evidenceRef) => conditions.push({ id, title, ok, detail, evidence: evidenceRef });

// 1. Every required gate has evidence and passed.
for (const gate of profile.requiredGates) {
  const e = evidence[gate];
  if (!e) add(`gate:${gate}`, `Required gate \`${gate}\` passed`, false, 'missing evidence (gate did not run or did not report)', null);
  else add(`gate:${gate}`, `Required gate \`${gate}\` passed`, e.status === 'pass', e.status === 'pass' ? summarize(e) : e.reasons.join('; '), link(gate));
}

// 2. Artifact provenance: built from the expected commit, and every deployed gate tested that same digest.
const build = evidence.build?.artifact;
if (!build?.sha256) {
  add('provenance:build', 'Artifact built and fingerprinted', false, 'no build digest recorded', link('build'));
} else {
  const shaOk = !args['expected-sha'] || build.commit === args['expected-sha'];
  add('provenance:commit', 'Artifact built from the commit under evaluation', shaOk,
    `${build.name} from ${build.commit?.slice(0, 7)}${shaOk ? '' : ` (expected ${args['expected-sha']?.slice(0, 7)})`}`, link('build'));
  const deployed = profile.requiredGates.filter((g) => evidence[g]?.environment);
  const mismatched = deployed.filter((g) => evidence[g].artifact?.sha256 !== build.sha256);
  add('provenance:digest', 'Every deployed gate tested the same artifact digest', deployed.length > 0 && mismatched.length === 0,
    mismatched.length ? `digest mismatch in: ${mismatched.join(', ')}` : `sha256:${build.sha256.slice(0, 16)}… verified in ${deployed.join(', ')}`, link('build'));
}

// 3. No unresolved critical findings.
const findings = evidence.static?.findings;
add('findings:critical', 'No unresolved critical or high findings', !!findings && findings.critical === 0 && findings.high === 0,
  findings ? `${findings.critical} critical, ${findings.high} high, ${findings.medium} medium` : 'static evidence missing', link('static'));

// 4. Coverage meets the policy threshold.
const cov = evidence.unit?.coverage;
add('coverage', `Unit coverage ≥ ${policy.coverage.minLinePercent}% lines / ${policy.coverage.minBranchPercent}% branches`,
  !!cov && cov.linePercent >= policy.coverage.minLinePercent && cov.branchPercent >= policy.coverage.minBranchPercent,
  cov ? `${cov.linePercent}% lines, ${cov.branchPercent}% branches` : 'coverage missing', link('unit'));

// 5. Deployment smoke result.
const smoke = evidence.smoke;
add('smoke:deployed', 'Smoke passed on a deployed environment', smoke?.status === 'pass' && !!smoke.environment,
  smoke?.environment ? `environment ${smoke.environment.id} (${smoke.environment.health?.version})` : 'no smoke deployment recorded', link('smoke'));

function summarize(e) {
  if (e.tests) return `${e.tests.passed}/${e.tests.total} tests passed${e.environment ? ` on ${e.environment.id}` : ''}`;
  if (e.findings) return `${e.findings.critical} critical, ${e.findings.high} high`;
  if (e.artifact) return `${e.artifact.name}`;
  return 'passed';
}

const failed = conditions.filter((c) => !c.ok);
const decision = failed.length === 0 ? 'GO' : 'NO-GO';
const result = {
  decision,
  profile: args.profile,
  profileLabel: profile.label,
  evaluatedAt: new Date().toISOString(),
  commit: args['expected-sha'] ?? build?.commit ?? null,
  artifact: build ?? null,
  runUrl,
  policy: {
    version: policy.policyVersion,
    rule: policy.decision.rule,
    fingerprints: {
      'gates/policy.json': fingerprint('gates/policy.json'),
      '.github/workflows/_quality-gates.yml': fingerprint('.github/workflows/_quality-gates.yml'),
    },
  },
  conditions,
  reasons: failed.map((c) => `${c.title}: ${c.detail}`),
  promotion: decision === 'GO'
    ? (args.profile === 'release' ? 'Eligible for promotion. Production deployment waits for human approval.' : 'Eligible to merge after human review. Not a production approval.')
    : 'Blocked. Fix the failing conditions; the same gates must pass again.',
};

const md = [
  `## Release readiness: ${decision === 'GO' ? '🟢 GO' : '🔴 NO-GO'}`,
  '',
  `**Profile:** ${profile.label} (\`${args.profile}\`) · **Commit:** \`${result.commit?.slice(0, 7) ?? 'n/a'}\` · **Artifact:** ${build ? `\`${build.name}\`` : 'n/a'}`,
  '',
  '| | Condition | Detail | Evidence |',
  '|---|---|---|---|',
  ...conditions.map((c) => `| ${c.ok ? '✅' : '❌'} | ${c.title} | ${c.detail.replaceAll('|', '\\|')} | ${c.evidence ?? '—'} |`),
  '',
  `**Decision rule:** ${policy.decision.rule}`,
  '',
  `**Next:** ${result.promotion}`,
  '',
  `<sub>Policy ${policy.policyVersion} · policy.json \`${result.policy.fingerprints['gates/policy.json']}\` · gate workflow \`${result.policy.fingerprints['.github/workflows/_quality-gates.yml']}\`${runUrl ? ` · [run](${runUrl})` : ''}</sub>`,
  '',
].join('\n');

mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, 'readiness.json'), `${JSON.stringify(result, null, 2)}\n`);
writeFileSync(join(args.out, 'readiness.md'), md);
process.stdout.write(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `decision=${decision}\n`);
process.exit(decision === 'GO' ? 0 : 1);
