#!/usr/bin/env bash
# Restore the repository to the demo start state:
#   main            -> tag demo-start   (contains the tax-rounding defect that only the extended pack catches)
#   demo/pr-savings -> tag demo-pr-savings (PR with the seeded pricing defect)
#   demo/pr-good    -> tag demo-pr-good    (known-good PR)
# Closes demo/agent PRs, deletes agent/* branches, closes agent escalation issues.
# Force-updating main needs a ruleset bypass for repository admins (see docs/SETUP.md).
set -euo pipefail
read -r -p "Reset $(gh repo view --json nameWithOwner -q .nameWithOwner) to the demo start state? [y/N] " ok
[[ "$ok" == "y" ]] || exit 1

for n in $(gh pr list --state open --limit 100 --json number,headRefName -q '.[] | select(.headRefName | test("^(demo|agent)/")) | .number'); do
  gh pr close "$n" --comment "Demo reset."
done
# Issues the agent opens: "Agent triage: human action required" and "Remediation agent could not run".
for n in $(gh issue list --state open --limit 100 --json number,title -q '.[] | select(.title | test("Agent triage|Remediation agent")) | .number'); do
  gh issue close "$n" --comment "Demo reset."
done
git fetch origin --tags --prune
for b in $(git ls-remote --heads origin 'agent/*' | awk '{print $2}' | sed 's#refs/heads/##'); do
  git push origin --delete "$b"
done
git push --force origin "demo-start^{commit}:refs/heads/main"
git push --force origin "demo-pr-savings^{commit}:refs/heads/demo/pr-savings"
git push --force origin "demo-pr-good^{commit}:refs/heads/demo/pr-good"
echo "Reset complete. The push to main starts a Release run that will end NO-GO (expected: the tax defect is present)."
