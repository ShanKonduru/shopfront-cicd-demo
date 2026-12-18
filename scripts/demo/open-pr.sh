#!/usr/bin/env bash
# Open one of the prepared demo pull requests.
# usage: scripts/demo/open-pr.sh defect   # deterministic failing PR (seeded pricing defect)
#        scripts/demo/open-pr.sh good     # known-good PR (all gates pass)
set -euo pipefail
case "${1:-}" in
  defect)
    gh pr create --base main --head demo/pr-savings \
      --title "Show customer savings in the cart summary" \
      --body "Adds \`savingsCents\` (discount + waived shipping) to the quote API and a **You saved** line in the cart summary. Also simplifies the quote calculation in \`backend/src/pricing.js\`. Tests updated for the new field." ;;
  good)
    gh pr create --base main --head demo/pr-good \
      --title "Format order confirmation numbers" \
      --body "Shows order confirmations as \`SF-000042\` instead of \`#42\`. Frontend only, with unit tests." ;;
  *) echo "usage: $0 defect|good" >&2; exit 2 ;;
esac
