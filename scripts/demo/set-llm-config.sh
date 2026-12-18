#!/usr/bin/env bash
# Copy the agent's LLM settings from a local .env into GitHub Actions configuration.
# Keys and endpoints become *secrets*; non-sensitive settings become *variables*. Values are never printed.
# usage: scripts/demo/set-llm-config.sh [.env]
set -euo pipefail
ENV_FILE=${1:-.env}
[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE" >&2; exit 1; }

value() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -E 's/^["'\'']//; s/["'\'']$//'; }

SECRETS=(AZURE_API_KEY AZURE_ENDPOINT OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY)
VARIABLES=(DEFAULT_LLM_PROVIDER AGENT_LLM_PROVIDER AGENT_MODEL AZURE_DEPLOYMENT AZURE_API_VERSION AZURE_OPENAI_TEMPERATURE
           OPENAI_MODEL ANTHROPIC_MODEL GEMINI_MODEL OLLAMA_BASE_URL OLLAMA_MODEL)

for name in "${SECRETS[@]}"; do
  v=$(value "$name" || true)
  [[ -n "$v" ]] || continue
  printf '%s' "$v" | gh secret set "$name" >/dev/null && echo "secret   $name set"
done
for name in "${VARIABLES[@]}"; do
  v=$(value "$name" || true)
  [[ -n "$v" ]] || continue
  gh variable set "$name" --body "$v" >/dev/null && echo "variable $name set"
done
echo "Only the agent's LLM settings are copied. Other entries in $ENV_FILE are ignored."
