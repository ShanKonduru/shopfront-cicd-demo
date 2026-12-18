// Build: syntax-check all three tiers and package one immutable release bundle.
// Output: dist/shopfront-<version>.tgz plus dist/build-info.json (with sha256 digest).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TIERS = ['frontend/src', 'api/src', 'backend/src'];
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

function git(...args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function jsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsFiles(path);
    return path.endsWith('.js') ? [path] : [];
  });
}

const commit = process.env.GITHUB_SHA ?? git('rev-parse', 'HEAD');
const version = `${pkg.version}+${commit.slice(0, 7)}`;

// 1. Compile check every tier (node --check parses without executing).
let checked = 0;
for (const tier of TIERS) {
  for (const file of jsFiles(tier)) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    checked += 1;
  }
}

// 2. Stage the runtime files.
rmSync('dist', { recursive: true, force: true });
const stage = join('dist', 'stage');
for (const tier of TIERS) cpSync(tier, join(stage, tier), { recursive: true });
cpSync('package.json', join(stage, 'package.json'));
const inner = {
  name: pkg.name,
  version,
  commit,
  ref: process.env.GITHUB_REF ?? git('rev-parse', '--abbrev-ref', 'HEAD'),
  builtAt: new Date().toISOString(),
  runId: process.env.GITHUB_RUN_ID ?? 'local',
  node: process.version,
};
writeFileSync(join(stage, 'build-info.json'), `${JSON.stringify(inner, null, 2)}\n`);

// 3. Package and fingerprint.
const artifact = `shopfront-${version.replace('+', '_')}.tgz`;
execFileSync('tar', ['-czf', join('..', artifact), '.'], { cwd: stage, stdio: 'inherit' });
const digest = createHash('sha256').update(readFileSync(join('dist', artifact))).digest('hex');
rmSync(stage, { recursive: true, force: true });

const info = { ...inner, artifact, sha256: digest, filesChecked: checked, tiers: TIERS };
writeFileSync(join('dist', 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
writeFileSync(join('dist', 'SHA256SUMS'), `${digest}  ${artifact}\n`);
process.stdout.write(`built ${artifact}\nsha256 ${digest}\n${checked} source files compile-checked across ${TIERS.length} tiers\n`);
