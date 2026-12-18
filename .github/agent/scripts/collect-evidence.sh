#!/usr/bin/env bash
# Gather the evidence the agent reads: gate evidence + readiness packet artifacts, a sanitized tail
# of the failed job logs, run metadata, and the relevant code changes. Read-only token.
# env: GH_TOKEN, GITHUB_REPOSITORY, RUN_ID, MODE, HEAD_SHA, HEAD_BRANCH, BASE_BRANCH, PR_NUMBER, WORKFLOW, RUN_URL
set -euo pipefail
export GH_REPO="$GITHUB_REPOSITORY"
mkdir -p triage/evidence triage/readiness

gh run download "$RUN_ID" --pattern 'evidence-*' --dir triage/evidence-raw || echo "warning: no evidence artifacts"
find triage/evidence-raw -name '*.json' -exec cp {} triage/evidence/ \; 2>/dev/null || true
rm -rf triage/evidence-raw
gh run download "$RUN_ID" --name readiness-packet --dir triage/readiness || echo "warning: no readiness packet"

# Failed job logs: keep the tail, strip ANSI, redact anything token-like.
gh run view "$RUN_ID" --log-failed 2>/dev/null \
  | sed -E 's/\x1B\[[0-9;]*[A-Za-z]//g' \
  | sed -E 's/(gh[pousr]_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16})/[REDACTED]/g' \
  | tail -n 400 > triage/failed-jobs.log || true

gh run view "$RUN_ID" --json jobs -q '[.jobs[] | {name, conclusion}]' > triage/jobs.json || echo '[]' > triage/jobs.json

if [[ "$MODE" == "pr" ]]; then
  git fetch --no-tags --depth=200 origin "$BASE_BRANCH" >/dev/null 2>&1 || true
  git diff "origin/$BASE_BRANCH...$HEAD_SHA" > triage/changes.diff || true
  git diff --name-only "origin/$BASE_BRANCH...$HEAD_SHA" > triage/changed-files.txt || true
else
  git log -n 10 -p --format='commit %H%nAuthor: %an%nDate: %ad%n%n    %s%n' -- frontend/src api/src backend/src > triage/changes.diff || true
  git log -n 10 --name-only --format='%h %s' -- frontend/src api/src backend/src > triage/changed-files.txt || true
fi
head -c 200000 triage/changes.diff > triage/changes.tmp && mv triage/changes.tmp triage/changes.diff

node -e '
const fs = require("fs");
const gates = fs.readdirSync("triage/evidence").map(f => JSON.parse(fs.readFileSync("triage/evidence/" + f, "utf8")));
const ctx = {
  workflow: process.env.WORKFLOW, mode: process.env.MODE, runId: process.env.RUN_ID, runUrl: process.env.RUN_URL,
  headSha: process.env.HEAD_SHA, headBranch: process.env.HEAD_BRANCH, baseBranch: process.env.BASE_BRANCH,
  prNumber: process.env.PR_NUMBER || null,
  jobs: JSON.parse(fs.readFileSync("triage/jobs.json", "utf8")),
  failedGates: gates.filter(g => g.status !== "pass").map(g => ({ gate: g.gate, reasons: g.reasons, failures: g.failures })),
  passedGates: gates.filter(g => g.status === "pass").map(g => g.gate),
  changedFiles: fs.readFileSync("triage/changed-files.txt", "utf8").split("\n").filter(Boolean),
};
fs.writeFileSync("triage/context.json", JSON.stringify(ctx, null, 2));
console.log(`evidence collected: ${gates.length} gate records, failed: ${ctx.failedGates.map(g => g.gate).join(", ") || "none"}`);
'
