# One-time setup (GitHub)

About 15 minutes. You need a GitHub account with `gh` logged in and access to an LLM (the demo uses Azure OpenAI `gpt-4.1`).

## 1. Create the public repository and push everything

```bash
gh repo create <owner>/shopfront-cicd-demo --public --source . --remote origin
git push -u origin main
git push origin demo/pr-savings demo/pr-good --tags
```

The tags hold the demo states. `scripts/demo/reset-demo.sh` uses them to restore the repository after each rehearsal.

| Tag | What it is |
|---|---|
| `demo-baseline` | clean code: every gate passes, including the extended pack |
| `demo-start` | `demo-baseline` + one commit with a tax rounding defect. **`main` sits here when the demo starts** |
| `demo-pr-savings` | feature branch for the failing PR (savings line, plus a seeded pricing defect) |
| `demo-pr-good` | feature branch for the known-good PR |

## 2. Configure the repository

```bash
bash scripts/demo/configure-repo.sh <approver-login> [<approver-login> ...]
# For a solo rehearsal where you cannot approve your own PRs: APPROVALS=0 bash scripts/demo/configure-repo.sh
```

The script sets these, which you can also set by hand:

| Setting | Value | Why |
|---|---|---|
| Settings → Actions → General → Workflow permissions | Read repository contents; **Allow GitHub Actions to create and approve pull requests** turned on | The agent's `propose` job opens PRs with `GITHUB_TOKEN`. No workflow approves anything. |
| Settings → Environments → `production` | Required reviewers = the release approver(s); deployment branches = `main` | Production promotion is a human decision |
| Settings → Rules → Rulesets → `protect-main` | Require PR, N approvals, required check **`quality / Release readiness (GO/NO-GO)`**, block force-push and deletion; Repository admin can bypass | Merge is blocked until the gates say GO. The bypass exists only so the demo can be reset. |

Also recommended: Settings → Actions → General → **Require approval for all outside collaborators** on fork PRs.

## 3. LLM configuration (secrets and variables)

The agent's LLM is chosen by the factory (see README → *The agents*). For the demo it is **Azure OpenAI `gpt-4.1`**.
Copy the settings from your local `.env`. Keys and endpoints become secrets, the rest become variables, and no value is printed:

```bash
bash scripts/demo/set-llm-config.sh .env
```

| Name | Kind | Demo value / meaning |
|---|---|---|
| `DEFAULT_LLM_PROVIDER` | variable | `AZURE` (also: `OPENAI`, `ANTHROPIC`, `GEMINI`, `OLLAMA`) |
| `AZURE_API_KEY`, `AZURE_ENDPOINT` | secrets | Azure OpenAI resource key and endpoint |
| `AZURE_DEPLOYMENT`, `AZURE_API_VERSION`, `AZURE_OPENAI_TEMPERATURE` | variables | `gpt-4.1`, the API version, and an optional temperature |
| `AGENT_LLM_PROVIDER`, `AGENT_MODEL` | variables, optional | Override the provider or model for every agent without editing `agents.json` |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | secrets, optional | Only needed if you switch to that provider |

To switch the whole demo to another LLM, change `DEFAULT_LLM_PROVIDER` (and set that provider's key). To pin one agent to an LLM,
set `"llm": { "provider": "anthropic", "model": "claude-opus-5-5" }` on it in `.github/agent/agents.json`.

LLM keys are present only in the agent step. Checks the agent runs (unit tests, regression) are started with a scrubbed
environment, so repository code cannot read the keys. Still, use a key dedicated to this demo, with quota or spend limits.
Never commit `.env` (it is in `.gitignore`).

Optional: `AGENT_GH_TOKEN`, a **GitHub App** installation token or fine-grained token scoped to this repository
(contents and pull requests: write). With it, the agent's PRs trigger `pull_request` workflows directly.
Without it, which is the default, the `propose` job starts the same workflow on the remediation branch with
`workflow_dispatch`. The gates are the same either way. Do not use your personal token: the PRs would then be
authored by you, and you could not approve them.

## 4. CODEOWNERS

Replace `@GATE_OWNER` in `.github/CODEOWNERS` with the gate owner (a user or team). Merge that change, then
optionally turn on **Require review from Code Owners** in the ruleset. After that, any human change to gates,
tests, workflows or policy needs the gate owner's review as well.

## 5. Verify before the first rehearsal

- [ ] Actions tab shows 6 workflows: PR Validation, Nightly Regression, Release, Agent Triage, Agent Runtime CI, Quality Gates (reusable)
- [ ] The first push to `main` (at `demo-start`) ran **Release** and ended **NO-GO**, failing only `regression-extended`. This is expected.
- [ ] `bash scripts/demo/open-pr.sh good`: all PR checks pass, a readiness comment shows **GO**. Close the PR afterwards.
- [ ] Merge is blocked on a PR whose readiness check failed (try it on the defect PR in rehearsal)
- [ ] `production` environment shows the required reviewers
- [ ] `gh secret list` shows `AZURE_API_KEY` and `AZURE_ENDPOINT`; `gh variable list` shows `DEFAULT_LLM_PROVIDER` and `AZURE_DEPLOYMENT`
- [ ] A full rehearsal of `docs/DEMO-RUNBOOK.md`, then `bash scripts/demo/reset-demo.sh`
