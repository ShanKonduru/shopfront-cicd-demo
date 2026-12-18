// Custom node:test reporter that writes machine-readable evidence (JSON) for the gates.
// Used alongside the human-readable "spec" reporter; see package.json scripts.
import { relative } from 'node:path';

const MAX_MESSAGE = 1200;

function failureMessage(error) {
  if (!error) return '';
  const cause = error.cause ?? error;
  const parts = [cause.message ?? String(cause)];
  if (cause.expected !== undefined || cause.actual !== undefined) {
    parts.push(`expected: ${JSON.stringify(cause.expected)}`, `actual:   ${JSON.stringify(cause.actual)}`);
  }
  return parts.join('\n').slice(0, MAX_MESSAGE);
}

export default async function* evidenceReporter(source) {
  const tests = [];
  let coverage = null;
  const started = Date.now();

  for await (const event of source) {
    const { type, data } = event;
    if ((type === 'test:pass' || type === 'test:fail') && data.details?.type !== 'suite') {
      tests.push({
        name: data.name,
        file: data.file ? relative(process.cwd(), data.file).replaceAll('\\', '/') : null,
        status: type === 'test:pass' ? (data.skip ? 'skipped' : 'passed') : 'failed',
        durationMs: Math.round(data.details?.duration_ms ?? 0),
        ...(type === 'test:fail' && { failure: failureMessage(data.details?.error) }),
      });
    }
    if (type === 'test:coverage') {
      const t = data.summary.totals;
      coverage = {
        linePercent: Number(t.coveredLinePercent.toFixed(2)),
        branchPercent: Number(t.coveredBranchPercent.toFixed(2)),
        functionPercent: Number(t.coveredFunctionPercent.toFixed(2)),
        files: data.summary.files.map((f) => ({
          file: relative(process.cwd(), f.path).replaceAll('\\', '/'),
          linePercent: Number(f.coveredLinePercent.toFixed(2)),
        })),
      };
    }
  }

  const failed = tests.filter((t) => t.status === 'failed').length;
  const summary = {
    total: tests.length,
    passed: tests.filter((t) => t.status === 'passed').length,
    failed,
    skipped: tests.filter((t) => t.status === 'skipped').length,
    durationMs: Date.now() - started,
  };
  yield `${JSON.stringify({ summary, coverage, tests }, null, 2)}\n`;
}
