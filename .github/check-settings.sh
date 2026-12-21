#!/usr/bin/env bash
# Read-only unless explicitly invoked with --apply. Never change repository visibility.
set -euo pipefail

case "${1:-}" in
  ""|--apply) ;;
  *) echo "Usage: bash .github/check-settings.sh [--apply]" >&2; exit 2 ;;
esac
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
base="repos/$repo"
branch=$(gh api "$base" --jq .default_branch)
[[ "$branch" == main ]] || { echo "Expected main in $repo" >&2; exit 1; }
echo "Checking $repo on main"
status=0
if ! gh api "$base/vulnerability-alerts" --silent; then
  if [[ ${1:-} == --apply ]]; then
    gh api -X PUT "$base/vulnerability-alerts" --silent
    gh api "$base/vulnerability-alerts" --silent
  else
    status=1
  fi
fi
if ! gh api "$base/private-vulnerability-reporting" --jq .enabled | grep -qx true; then
  if [[ ${1:-} == --apply ]] && [[ $(gh api "$base" --jq .private) == false ]]; then
    gh api -X PUT "$base/private-vulnerability-reporting" --silent
    gh api "$base/private-vulnerability-reporting" --jq .enabled | grep -qx true
  else
    echo "Private reporting unavailable or disabled. Follow SECURITY.md."
    status=1
  fi
fi
protection="$base/branches/main/protection"
if [[ ${1:-} == --apply ]] && [[ $(gh api "$base/branches/main" --jq .protected) == false ]]; then
  # Only create a policy on an unprotected branch. Keep existing policies intact.
  gh api -X PUT "$protection" --silent --input - <<'JSON'
{
  "required_status_checks": {"strict":true, "contexts":["verify"]},
  "enforce_admins": true,
  "required_pull_request_reviews": {"required_approving_review_count":0},
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
fi
if ! gh api "$protection" | jq -e '
  (.required_status_checks.contexts | index("verify") != null) and
  .required_status_checks.strict and .enforce_admins.enabled and
  (.required_pull_request_reviews != null) and
  (.allow_force_pushes.enabled == false) and (.allow_deletions.enabled == false)
' >/dev/null; then
  echo "Main protection unavailable or incomplete."
  status=1
fi
exit "$status"
