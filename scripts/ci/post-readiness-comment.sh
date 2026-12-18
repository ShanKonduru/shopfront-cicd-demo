#!/usr/bin/env bash
# Post (or update) the readiness packet as a single sticky comment on the related PR.
# On agent remediation branches the comment is framed as the agent-fix verification result.
# usage: post-readiness-comment.sh <readiness.md>   env: GH_TOKEN, PR_NUMBER?, HEAD_BRANCH, GITHUB_*
set -euo pipefail
FILE=${1:?readiness markdown}
export GH_REPO="${GITHUB_REPOSITORY}"
[[ -f "$FILE" ]] || { echo "no readiness packet to post"; exit 0; }

PR="${PR_NUMBER:-}"
if [[ -z "$PR" && -n "${HEAD_BRANCH:-}" ]]; then
  PR=$(gh pr list --head "$HEAD_BRANCH" --state open --json number -q '.[0].number' || true)
fi
[[ -n "$PR" ]] || { echo "no open PR for ${HEAD_BRANCH:-this ref}; packet is in the job summary and readiness-packet artifact"; exit 0; }

MARKER="<!-- readiness:${GITHUB_WORKFLOW} -->"
BODY_FILE=$(mktemp)
{
  echo "$MARKER"
  if [[ "${HEAD_BRANCH:-}" == agent/* ]]; then
    if grep -q '🟢 GO' "$FILE"; then
      echo "### 🤖 Agent fix verification: **FIXED** — the unchanged gates (*${GITHUB_WORKFLOW}*) now pass"
    else
      echo "### 🤖 Agent fix verification: **STILL FAILING** — human action required"
    fi
    echo
  fi
  echo "_${GITHUB_WORKFLOW} · run [#${GITHUB_RUN_NUMBER}](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}) · $(date -u +%Y-%m-%dT%H:%MZ)_"
  echo
  cat "$FILE"
} > "$BODY_FILE"

EXISTING=$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR}/comments" --paginate \
  -q ".[] | select(.body | startswith(\"${MARKER}\")) | .id" | tail -n1 || true)
if [[ -n "$EXISTING" ]]; then
  gh api -X PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${EXISTING}" -F body=@"$BODY_FILE" >/dev/null
  echo "updated readiness comment on PR #$PR"
else
  gh pr comment "$PR" --body-file "$BODY_FILE"
fi
