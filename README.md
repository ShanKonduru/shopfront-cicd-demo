# Shopfront: governed CI/CD with an agent in the loop

A small three-tier e-commerce sample used to demonstrate one idea:

> One change moves through **fixed quality gates**. A failed check blocks progression. An agent
> diagnoses the failure from evidence and **proposes** a code-level repair. The **same, unchanged**
> gates re-run, and a release-readiness decision (GO / NO-GO) is produced. Production promotion
> stays behind human approval. The agent can never weaken, skip or edit the gates it must pass.

The demo runs in **GitHub Actions** on a public sample app. It does not show or claim an Azure
integration. The test commands and readiness rule are portable, so they can be mapped to Azure Pipelines later.

## The application (three tiers)

| Tier | Path | What it does |
|---|---|---|
| Frontend | `frontend/src` | Static storefront (browse, cart, checkout). Pure view logic in `cart-view.js` is unit-tested. |
| API | `api/src` | Node HTTP API: `/health`, `/api/products`, `/api/quote`, `/api/orders`. Request validation. Serves the frontend. |
| Backend + DB | `backend/src` | Pricing, discounts, shipping, tax (integer cents), order service, SQLite database (`node:sqlite`), **test payment stub**. |

No third-party runtime dependencies. Needs Node 22.13+ (CI uses Node 24).

```bash
npm start                      # http://localhost:3000 (in-memory DB)
npm test                       # static + unit + integration
npm run verify:local           # smoke + core + extended regression against a local in-process server
```

## Gates (defined once, used everywhere)

All three pipelines call the same reusable workflow, [`.github/workflows/_quality-gates.yml`](.github/workflows/_quality-gates.yml),
with a profile from [`gates/policy.json`](gates/policy.json) (the protected policy file).

| Gate | Check | Evidence |
|---|---|---|
| `build` | `npm ci`, compile-check all three tiers, package **one** immutable bundle (`.tgz`) + sha256 | `build-info.json`, digest |
| `unit` | 28 unit tests across frontend, API and backend + coverage (min 80% lines / 70% branches) | counts, coverage |
| `static` | syntax, secret patterns, dangerous APIs, `npm audit` (0 critical / 0 high allowed) | findings by severity |
| `integration` | API contract + service-to-database tests against an ephemeral SQLite database | contract report |
| `smoke` | deploy the bundle to an isolated environment (digest verified), health + critical journey | environment ID, result |
| `regression-core` | 7 named scenarios on the checkout path: browse, quote, discount, free shipping, checkout, declined card, stock | named scenarios |
| `regression-extended` | 16-case golden tax table across 8 jurisdictions (**nightly and release only**) | named scenarios |
| **readiness** | aggregates all evidence against the policy and decides GO / NO-GO | readiness packet |

Coverage counts the modules that the unit tests load. The HTTP server (`api/src/server.js`), the entry point and the browser bootstrap (`frontend/src/app.js`) are exercised by the integration, smoke and regression packs instead.

**Decision rule** (from `gates/policy.json`): GO only when every required gate passed, evidence is complete,
every deployed gate tested the same artifact digest that was built, and there are no unresolved
critical findings. Anything else is NO-GO.

| Profile | Trigger | Required gates |
|---|---|---|
| `pr` | `pull_request` ([PR Validation](.github/workflows/pr-validation.yml)) | build, unit, static, integration, smoke, regression-core |
| `nightly` | `schedule` + `workflow_dispatch` ([Nightly Regression](.github/workflows/nightly-regression.yml)) | the above + regression-extended |
| `release` | push to `main` ([Release](.github/workflows/release.yml)) | the above + regression-extended, then human-approved promotion |

The PR suite and the extended regression pack have **intentionally different scopes**. The extended tax
table is slower and broader, so it runs nightly and before release, not on every PR.

## The agents: registry, LLM factory, sandboxed tools

The agents are not tied to one LLM vendor. Everything lives in `.github/agent/` (protected configuration):

| Piece | File | Role |
|---|---|---|
| Agent registry | [`agents.json`](.github/agent/agents.json) | Declares each agent: its prompt, allowed tools, whether it may edit code, an optional LLM override, and limits. Ships with `code-remediation` (diagnose + fix) and `diagnose-only` (read-only triage). |
| Routing | [`policy.json`](.github/agent/policy.json) → `triggerWorkflows.<workflow>.agent` | Which agent handles a failure of which workflow |
| LLM factory | [`runtime/llm/factory.mjs`](.github/agent/runtime/llm/factory.mjs) | Builds the client: **Azure OpenAI** (default; the demo uses `gpt-4.1`), OpenAI, Anthropic (Claude), Gemini and Ollama built in. `registerProvider()` adds more. |
| Adapters | `runtime/llm/openai-compatible.mjs`, `runtime/llm/anthropic.mjs` | Official SDKs (`openai`, `@anthropic-ai/sdk`). Each adapter keeps the conversation in its provider's own format. |
| Tools | [`runtime/tools.mjs`](.github/agent/runtime/tools.mjs) | No shell. `read_file`, `list_files`, `search`, `git_log`/`git_show`/`git_diff`, `run_check` (named checks only, with credentials stripped from the environment), `edit_file` (allowlisted paths only), `submit_diagnosis` |
| Loop + CLI | `runtime/agent-loop.mjs`, `runtime/run-agent.mjs` | Provider-neutral tool loop with turn, tool-call and token limits; writes `agent-result.json` (provider, model, usage, tool transcript) |

**Choosing the LLM.** The provider comes from the first of these that is set: the agent's `llm.provider` in `agents.json` →
repo variable `AGENT_LLM_PROVIDER` → `DEFAULT_LLM_PROVIDER` → `azure`. The model comes from the agent's `llm.model` →
`AGENT_MODEL` → the provider's own setting (`AZURE_DEPLOYMENT`, `OPENAI_MODEL`, `ANTHROPIC_MODEL` (default `claude-opus-5-5`), `GEMINI_MODEL`, `OLLAMA_MODEL`).
Switching vendors is a configuration change. The guardrails, evidence and PR flow stay the same.

```bash
npm run agent:list                         # show registered agents
npm run test:agent                         # runtime tests (scripted fake LLM, no network)
# run an agent locally against a prepared triage/ folder, using your local .env:
node .github/agent/runtime/run-agent.mjs --agent code-remediation --repo . --env-file .env
```

## Release Control Tower (local console for human decisions)

`npm run console` → http://localhost:4800. It's a local web page that uses your `gh` login. It shows each change moving through the gates and the agent loop, the agent's diagnosis and diff,
and every pending human decision. Approve, request changes, merge and production approval are the **real GitHub actions, performed as you**.
GitHub's rules still apply and GitHub keeps the audit trail. The console adds two refusals of its own: no merge unless the readiness check is GO, and no merge of agent-written code
until a human has approved that exact commit. It listens on localhost only and refuses cross-site requests.

## Two triggers, one controlled path

[`agent-triage.yml`](.github/workflows/agent-triage.yml) runs on `workflow_run` when **PR Validation** or
**Nightly Regression** fails:

1. **PR / check-in trigger.** A PR fails its required check, and merge is blocked. The agent reads the run's
   evidence and the PR diff, then opens a remediation PR **into the PR's branch**. It also comments on the original PR.
2. **Failed pipeline with no new PR.** A scheduled or manually started nightly run fails on `main`. The agent
   reads the evidence and recent commits, then opens a remediation PR **into `main`**. "No PR" describes the
   trigger. It is not an exception to code review.

In both cases, the same gate workflow is then re-run on the remediation branch, and the result is posted on the
remediation PR as **FIXED** or **STILL FAILING (human action required)**.

### Guardrails (enforced by the pipeline, not by the agent's good behavior)

| Guardrail | How |
|---|---|
| Gates, thresholds, policy and tests are read-only to the agent | `propose` job rejects any patch touching `.github/`, `gates/`, `tests/`, `scripts/`, `package*.json` ([policy](.github/agent/policy.json)); CODEOWNERS + ruleset protect them for humans too |
| Only allowlisted application paths | patch paths must be under `frontend/src/`, `api/src/`, `backend/src/`; ≤ 3 files, ≤ 60 lines, text edits only |
| Privilege separation | `diagnose` (runs code + agent) has a **read-only** token and no GitHub credentials in the agent step. Checks that the agent starts run with LLM keys **removed** from their environment. `propose` (write token) **never executes repo code**: it only validates and applies the patch with git |
| Trusted origins only | same-repo runs only (no forks); agent config, prompt and scripts are loaded from the default branch, not from the failing commit |
| No loops, no duplicates | ignores `agent/*` branches; one attempt per failed run (dedupe on `agent/fix-run-<run id>`); concurrency keyed by run id |
| No self-approval / self-merge / direct push to `main` | agent identity can push `agent/*` branches and open PRs only; ruleset requires review + passing readiness check |
| Non-code failures escalate | flaky, infrastructure, environment or test-defect classifications produce **human action required**, not a code change |
| Agent/tooling failure ≠ software failure | if the agent cannot run, the triage outcome is `agent_failure`; the original run stays failed |
| Audit trail | `agent-audit-<run id>` artifact: triggering run, agent id + LLM provider/model + token usage, every tool call, evidence read, diagnosis, guard checks, files changed, patch hash, PR, rerun |
| Disposable environments, stubbed payment | every deployed gate gets a fresh process + fresh database on a runner; payment is `tok_test_*` tokens only |

## Release and promotion

`Release` builds one candidate on `main`, runs the `release` profile against it, and publishes GO / NO-GO.
Only a GO candidate reaches the `promote` job. That job waits for a **human approval** on the `production` environment,
verifies that the artifact's sha256 is the one that earned GO, deploys that same bundle (no rebuild) to a
production-like **demo** environment, smoke-tests it, and records the approver's identity.

## Repository map

```
frontend/src  api/src  backend/src      application (agent may propose changes here only)
tests/{unit,integration,smoke,regression/{core,extended}}
gates/policy.json                       gate + release policy (protected)
scripts/build.mjs, scripts/ci/*         build, deploy, evidence, readiness (protected)
.github/workflows/*                     pipelines (protected)
.github/agent/*                         agent prompt, permissions, guard, policy (protected)
docs/SETUP.md                           one-time GitHub setup
docs/DEMO-RUNBOOK.md                    18-minute live demo script, cues and fallbacks
scripts/demo/*                          demo state: seed, open PRs, reset
```
