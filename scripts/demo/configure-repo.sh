#!/usr/bin/env bash
# One-time GitHub configuration for the demo repository (run by a repo admin with gh logged in).
#   - Actions: read-only default token; allow Actions to create PRs (the agent proposes PRs)
#   - Environment "production": required reviewer(s), main branch only
#   - Ruleset on main: PR required, readiness check required, no force-push/deletion (admins may bypass for demo reset)
# usage: scripts/demo/configure-repo.sh [approver-login ...]   (default approver: you)
# env:   APPROVALS=1   required PR approvals on main (set 0 for a solo rehearsal)
set -euo pipefail
R=$(gh repo view --json nameWithOwner -q .nameWithOwner)
APPROVALS=${APPROVALS:-1}
CHECK='quality / Release readiness (GO/NO-GO)'
APPROVERS=("$@")
[[ ${#APPROVERS[@]} -gt 0 ]] || APPROVERS=("$(gh api user -q .login)")

echo "Configuring $R"

echo "- Actions: default token read-only; allow Actions to create pull requests"
gh api -X PUT "repos/$R/actions/permissions/workflow" \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true >/dev/null

echo "- Environment 'production' with required reviewers: ${APPROVERS[*]}"
reviewers=$(for a in "${APPROVERS[@]}"; do printf '{"type":"User","id":%s},' "$(gh api "users/$a" -q .id)"; done)
gh api -X PUT "repos/$R/environments/production" --input - >/dev/null <<JSON
{ "reviewers": [${reviewers%,}], "prevent_self_review": false,
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
gh api -X POST "repos/$R/environments/production/deployment-branch-policies" -f name=main -f type=branch >/dev/null 2>&1 || true

echo "- Ruleset 'protect-main': PR + $APPROVALS approval(s) + required check '$CHECK'"
existing=$(gh api "repos/$R/rulesets" -q '.[] | select(.name=="protect-main") | .id' || true)
method=POST; path="repos/$R/rulesets"
[[ -n "$existing" ]] && { method=PUT; path="repos/$R/rulesets/$existing"; }
gh api -X "$method" "$path" --input - >/dev/null <<JSON
{
  "name": "protect-main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [ { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" } ],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": $APPROVALS,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": false,
        "required_status_checks": [ { "context": "$CHECK", "integration_id": 15368 } ] } }
  ]
}
JSON

echo
echo "Done. Still to do by hand (see docs/SETUP.md):"
echo "  1. gh secret set ANTHROPIC_API_KEY        (use a spend-limited key)"
echo "  2. Replace @GATE_OWNER in .github/CODEOWNERS, then optionally require code-owner review in the ruleset"
gh secret list | grep -q ANTHROPIC_API_KEY && echo "  (ANTHROPIC_API_KEY is already set)" || true
