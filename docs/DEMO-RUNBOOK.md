# Live demo runbook: 18-minute pipeline walkthrough

**Roles:** pipeline driver (shares screen, clicks), agent narrator (explains evidence and guardrails),
backup operator (watches runs in a second browser, approves PRs, and switches to the recording if needed).

**Expected durations (rehearsal 2026-12-18):** PR Validation ≈ 1 min · Agent Triage ≈ 2 min · gate re-run on the agent's fix ≈ 1–1.5 min ·
Nightly Regression ≈ 1 min · Release (until approval) ≈ 2 min. From opening the defect PR to the agent's fix being GO: ≈ 4 min.

## Before the session (T-60 to T-10 minutes)

- [ ] `bash scripts/demo/reset-demo.sh`. Afterwards `main` = `demo-start`, there are no open demo or agent PRs, and the latest Release run is NO-GO.
- [ ] `gh secret list` shows `AZURE_API_KEY` and `AZURE_ENDPOINT`, and `gh variable list` shows `AZURE_DEPLOYMENT=gpt-4.1`. Check the Azure deployment's quota.
- [ ] Start the console: `npm run console`, then open http://localhost:4800. The header must show your GitHub login and `Agent LLM: azure · gpt-4.1`.
- [ ] VS Code: open the repo on `main` (pulled), with the **GitHub Pull Requests** extension signed in.
- [ ] Open these tabs: repo home · Actions · `gates/policy.json` · `.github/agent/policy.json` · `tests/regression/extended/tax-jurisdictions.test.js`
- [ ] Have the fallback recording and screenshots ready (one per segment), labeled **"Recorded rehearsal, <date>"**
- [ ] Check githubstatus.com. If Actions is degraded, plan to use the recording and say so.

## The three views

| View | Used for | Never used for |
|---|---|---|
| **VS Code** | Making the change, committing, pushing, opening the PR | Approvals |
| **GitHub Actions** (browser) | Showing the real runs, logs, checks and the agent's PR: the system of record | Explaining status (the console does that) |
| **Release Control Tower** (http://localhost:4800) | Following each change stage by stage, reading the agent's diagnosis and diff, and making every human decision: approve, request changes, merge, approve production | Anything GitHub doesn't record. Each button performs the real GitHub action as you. |

Every stage in the console links to the matching GitHub page, so switch views by clicking, not by hunting through tabs.
The console refuses to merge anything whose readiness check is not GO, and any agent-written code nobody has approved.

**Say (when first showing the console):** "This is where people make decisions. It doesn't have its own approval system:
when I approve here, GitHub records the approval under my name, and GitHub's branch rules still apply."

## Opening line

> "Today we're running the demo in GitHub Actions on a public sample application. We're demonstrating the
> workflow, not an Azure integration. The key behavior is that the same quality policy governs both the
> PR path and the recovery path. When a run fails, the agent uses its evidence to propose a fix. It cannot
> change the gates or approve its own release. We can map the pattern to your Azure Pipelines, repository policies,
> test environments and release controls."

---

## 1. Orient (2 min)

**Show:** the repo README table of tiers → `.github/workflows/_quality-gates.yml` (the single gate definition)
→ `gates/policy.json` (thresholds, required gates per profile, decision rule).

**Say:**
- Three tiers: storefront, API, and a backend with a database. Payment is a test stub. Every environment is disposable.
- "There is one gate workflow. The PR, the nightly run and the release all call it. Only the profile changes."
- "This policy file is protected configuration. CODEOWNERS and the ruleset protect it from people, and the agent's guard rejects any change to it."

**Do (in the background, visibly):** "I'm also starting tonight's scheduled regression now, by hand, the same
way the 07:00 schedule starts it. We'll come back to it at the end."
`bash scripts/demo/run-nightly.sh` (or Actions → Nightly Regression → Run workflow → `main`)

## 2. PR path (5 min)

**Do (VS Code):** create a branch, make the savings change in `backend/src/pricing.js` / `frontend/src/cart-view.js`, commit, push, and open the PR from the GitHub Pull Requests panel.
**Fallback:** `bash scripts/demo/open-pr.sh defect` pushes the prepared branch ("Show customer savings in the cart summary") and opens the PR.
**Then:** switch to the console. The PR appears under *Changes in flight* and its stages fill in live.

**Show while it runs:** the PR's Checks tab. Build, static, unit and integration run in parallel. Smoke and
core regression deploy the **built bundle** (digest verified) to an isolated environment.

**Expected result:**
- ❌ `Unit tests + coverage`: *quote: tax is charged on the discounted amount*, expected tax 326 but got 362
- ❌ `Regression (core pack)`: **REG-CORE-03 discount code**
- ❌ `Release readiness`: **🔴 NO-GO**, posted as a PR comment with every condition and its evidence link
- Merge button blocked: required check failed

**Say:** "A real test failed, so the merge is blocked. The readiness packet shows each condition, the evidence for it and
the artifact digest. Nobody can override that from this PR."

## 3. Agent recovery (5 min)

**Show:** Actions → **Agent Triage** (started by the failure event, with no human action).
1. *Route failure to agent?* The eligibility checklist: same repo, trusted event, not an agent branch, not already handled.
2. *Agent diagnosis (read-only)*. The log shows which agent ran and on which LLM (`agent=code-remediation provider=azure model=gpt-4.1`) and every tool call it made. The job summary shows the diagnosis: root cause in `backend/src/pricing.js`
   (tax computed before the discount), the evidence it used, and its local pre-check.
3. *Guarded proposal (write)*. The guardrail checklist: no protected paths, only allowlisted paths, size limits, patch applies.

**Show:** the new PR **"🤖 Agent fix: …"** into `demo/pr-savings`, and the agent's comment on the original PR.
Open *Files changed*: only `backend/src/pricing.js`.

**Say:** "The agent is defined in a registry and its LLM comes from a factory. Today it's GPT-4.1 on Azure. Switching to Claude, Gemini or a local model is a configuration change, and the guardrails don't change."

**Say (the key point):** "The agent changed application code only. The tests, gate YAML and thresholds are
untouched, and the pipeline checked that, not just the agent. It can't merge this PR or approve it. It proposed the fix
and showed its evidence."

## 4. Rerun and decision (4 min)

**Show:** the agent PR's checks. The **same** PR Validation gates re-run on the fix branch. When they finish, the
agent PR shows the comment **"🤖 Agent fix verification: FIXED"** followed by **🟢 GO**.

**Point at the fingerprints** at the bottom of the readiness packet: the `policy.json` and gate workflow fingerprints
match the failing run's. Same policy, same gates.

**Do (console):** *Waiting for you* → **Review fix**. Walk the tabs: Diagnosis → Code changes → Readiness packet.
Type a short comment, then **Approve** and **Merge into demo/pr-savings**. The toast shows "Recorded in GitHub as <you>". Click through to show the review in GitHub.
The original PR re-runs and turns **GO**.

**Say:** "A GO on a PR means it can be merged after review. It is not a production approval. Production promotion is a separate,
manual step." Optionally show `Release` → `Promote to production (human approval)` waiting for a reviewer on an earlier GO run.

## 5. No-new-PR path (2 min)

**Show:** the Nightly Regression run started in step 1. It **failed**, and only in `Regression (extended tax pack)`:
8 of 16 golden tax cases are 1 cent low. Every other gate passed on the same artifact.

**Say:** "Nobody opened a PR. This failure came from the scheduled pipeline. The PR suite and the extended tax table have intentionally different scopes,
and the defect was already on main: a 'performance' commit swapped rounding for truncation."

**Show:** Agent Triage for that run → the remediation PR into `main` → root cause names the exact commit (`perf(tax): …`)
and `backend/src/tax.js`. The same extended regression re-runs on the fix branch → **FIXED / GO**.

**Say:** "'No PR' describes how the agent was triggered. It isn't an exception to review: the fix still arrives as a PR. After a human merges it,
the nightly run on main proves the recovery." If time is short, show that last part from the labeled recording.

If the agent had classified this as flaky, infrastructure or configuration, it would have made **no code change**
and opened a "human action required" issue instead.

---

## Fallbacks

| Problem | Action | Say |
|---|---|---|
| Actions queue is slow | Narrate the gate YAML and policy while waiting; switch to the recording after 3 min | "Switching to a recorded rehearsal from <date> for time" |
| Console won't load or shows Offline | Restart it (`npm run console`). If it still fails, approve and merge in GitHub's PR page and the environment approval on the Release run | "Same decision, same record: the console is just a cockpit over GitHub" |
| Agent run is slow or fails | Show the triage summary. An `agent_failure` outcome is itself a guardrail: the original run stays failed | "If the agent can't safely diagnose, the pipeline stays failed and a human is paged" |
| Agent proposes a different but valid fix | Fine. Review the diff live; the unchanged gates decide | "The gates are the arbiter, not the agent" |
| Someone asks about the red "PR Validation" run with 0 jobs on the agent's branch | Open it: no jobs ran. GitHub holds `pull_request` runs on PRs opened by the Actions bot and marks them failed when the PR closes. The gates ran in the dispatched run on the same commit (see the PR's checks) | "PRs opened by the pipeline's own token don't trigger workflows, so the pipeline starts the same gates explicitly. With a GitHub App token they'd trigger normally" |
| Agent touches a protected path | Show the guard's ❌ checks and the "human action required" comment | "This is the guardrail working" |

## Do not claim

- Any Azure integration (we can map the pattern to Azure Pipelines later; that is a follow-up item)
- That timings from this sample repo are QED DORA metrics
- That rollback or DORA dashboards are part of this demo, unless a verified rehearsal clip exists. If you show one, label it.

## After the session

`bash scripts/demo/reset-demo.sh`. The agent audit records (`agent-audit-<run id>` artifacts) stay on the runs.
