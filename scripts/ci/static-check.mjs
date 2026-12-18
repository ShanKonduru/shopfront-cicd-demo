// Static + security checks with zero third-party tooling:
//   - syntax check every source file
//   - secret patterns anywhere in the repo's code and config
//   - dangerous APIs in application tiers
//   - dependency audit (npm audit) against the lockfile
// Writes reports/static.json and exits non-zero when findings exceed gates/policy.json limits.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const policy = JSON.parse(readFileSync('gates/policy.json', 'utf8'));
const APP_TIERS = ['frontend/src', 'api/src', 'backend/src'];
const SCAN_ROOTS = [...APP_TIERS, 'tests', 'scripts', '.github', 'gates'];
const SELF = 'scripts/ci/static-check.mjs';

const SECRET_RULES = [
  { id: 'secret.aws-access-key', re: /AKIA[0-9A-Z]{16}/ },
  { id: 'secret.github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { id: 'secret.anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { id: 'secret.private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];
const CODE_RULES = [
  { id: 'code.eval', severity: 'high', re: /\beval\s*\(/ },
  { id: 'code.new-function', severity: 'high', re: /new\s+Function\s*\(/ },
  { id: 'code.child-process', severity: 'high', re: /from\s+['"]node:child_process['"]|require\(['"](node:)?child_process['"]\)/ },
  { id: 'code.inner-html', severity: 'medium', re: /\.innerHTML\s*=/ },
  { id: 'code.console-log', severity: 'low', re: /console\.log\(/ },
];

function walk(dir) {
  try {
    return readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules' || name === '.git') return [];
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  } catch {
    return [];
  }
}

const rel = (p) => relative(process.cwd(), p).replaceAll('\\', '/');
const findings = [];
let filesScanned = 0;

for (const root of SCAN_ROOTS) {
  for (const file of walk(root).filter((f) => /\.(m?js|json|ya?ml|sh|md|html|css)$/.test(f))) {
    const path = rel(file);
    if (path === SELF) continue;
    filesScanned += 1;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const isApp = APP_TIERS.some((t) => path.startsWith(`${t}/`)) && path.endsWith('.js');
    lines.forEach((text, i) => {
      for (const rule of SECRET_RULES) {
        if (rule.re.test(text)) findings.push({ rule: rule.id, severity: 'critical', file: path, line: i + 1 });
      }
      if (!isApp) return;
      for (const rule of CODE_RULES) {
        if (rule.re.test(text)) findings.push({ rule: rule.id, severity: rule.severity, file: path, line: i + 1 });
      }
    });
    if (isApp) {
      const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (check.status !== 0) {
        findings.push({ rule: 'syntax', severity: 'critical', file: path, line: 0, detail: check.stderr.split('\n').slice(0, 4).join(' ') });
      }
    }
  }
}

// Dependency audit (the app has no third-party runtime dependencies; this proves it stays that way).
let dependencyAudit;
try {
  const out = execFileSync('npm', ['audit', '--json', '--omit=dev'], { encoding: 'utf8', shell: process.platform === 'win32' });
  const meta = JSON.parse(out).metadata;
  dependencyAudit = { vulnerabilities: meta.vulnerabilities, dependencies: meta.dependencies };
} catch (err) {
  const parsed = (() => { try { return JSON.parse(err.stdout); } catch { return null; } })();
  dependencyAudit = parsed?.metadata ? { vulnerabilities: parsed.metadata.vulnerabilities } : { error: 'npm audit unavailable' };
}
const vuln = dependencyAudit.vulnerabilities ?? {};
for (const level of ['critical', 'high']) {
  if (vuln[level] > 0) findings.push({ rule: `dependency.${level}`, severity: level, file: 'package-lock.json', line: 0, detail: `${vuln[level]} ${level} advisories` });
}

const count = (s) => findings.filter((f) => f.severity === s).length;
const summary = { critical: count('critical'), high: count('high'), medium: count('medium'), low: count('low'), filesScanned };
const limits = policy.static;
const passed = summary.critical <= limits.maxCritical && summary.high <= limits.maxHigh;

mkdirSync('reports', { recursive: true });
writeFileSync('reports/static.json', `${JSON.stringify({ summary, limits, passed, dependencyAudit, findings }, null, 2)}\n`);

for (const f of findings) process.stdout.write(`${f.severity.toUpperCase().padEnd(8)} ${f.rule} ${f.file}:${f.line}${f.detail ? ` ${f.detail}` : ''}\n`);
process.stdout.write(`scanned ${filesScanned} files: ${summary.critical} critical, ${summary.high} high, ${summary.medium} medium, ${summary.low} low\n`);
process.stdout.write(`limits: critical <= ${limits.maxCritical}, high <= ${limits.maxHigh} -> ${passed ? 'PASS' : 'FAIL'}\n`);
process.exit(passed ? 0 : 1);
