// Run the smoke + regression packs against a local, in-process copy of the app
// (current working tree, fresh throwaway database). For developers and for the
// remediation agent's own pre-check. CI always runs the same packs against the
// packaged artifact instead.
//
// usage: node scripts/verify-local.mjs [smoke|core|extended|all]
import { spawn } from 'node:child_process';
import { startEphemeralApi } from '../tests/helpers/in-process-server.js';

const SUITES = {
  smoke: 'tests/smoke/*.test.js',
  core: 'tests/regression/core/*.test.js',
  extended: 'tests/regression/extended/*.test.js',
};
const which = process.argv[2] ?? 'all';
const selected = which === 'all' ? Object.keys(SUITES) : [which];
if (!selected.every((s) => SUITES[s])) {
  process.stderr.write(`usage: node scripts/verify-local.mjs [${Object.keys(SUITES).join('|')}|all]\n`);
  process.exit(2);
}

const api = await startEphemeralApi();
let failed = false;
try {
  for (const suite of selected) {
    process.stdout.write(`\n=== ${suite} (${SUITES[suite]}) against ${api.baseUrl} ===\n`);
    // async spawn: the in-process server must keep serving while the suite runs
    const code = await new Promise((resolve) => {
      spawn(process.execPath, ['--test', '--test-concurrency=1', SUITES[suite]], {
        stdio: 'inherit',
        env: { ...process.env, BASE_URL: api.baseUrl },
      }).on('exit', resolve);
    });
    if (code !== 0) failed = true;
  }
} finally {
  await api.stop();
}
process.exit(failed ? 1 : 0);
