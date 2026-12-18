#!/usr/bin/env bash
# Start the scheduled regression on cue (same workflow the cron schedule runs). No commit, no PR.
# usage: scripts/demo/run-nightly.sh [ref]   (default: main)
set -euo pipefail
REF=${1:-main}
gh workflow run nightly-regression.yml --ref "$REF"
sleep 4
RUN=$(gh run list --workflow nightly-regression.yml --branch "$REF" --limit 1 --json databaseId -q '.[0].databaseId')
echo "Nightly Regression run $RUN started on $REF"
gh run watch "$RUN" --exit-status || echo "Run $RUN failed: watch the Agent Triage workflow next."
