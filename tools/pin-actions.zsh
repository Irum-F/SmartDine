#!/usr/bin/env zsh
# Pins every "uses: owner/repo@tag" in .github/workflows to the exact commit that tag points to today.
# The tag stays as a comment, so you can still read it and Dependabot can still propose updates.
# Usage: tools/pin-actions.zsh   (needs the GitHub CLI, logged in: gh auth status)
set -euo pipefail
cd "${0:A:h}/.."

typeset -A resolved
files=(.github/workflows/*.{yml,yaml}(N))
(( ${#files} )) || { echo "No workflow files found"; exit 1; }

for file in $files; do
  refs=(${(f)"$(grep -oE 'uses:[[:space:]]*[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[A-Za-z0-9_.-]+' $file | sed -E 's/^uses:[[:space:]]*//' | sort -u || true)"})
  for ref in $refs; do
    action=${ref%@*}
    tag=${ref##*@}
    if [[ $tag =~ '^[0-9a-f]{40}$' ]]; then
      echo "already pinned  $file  $action"
      continue
    fi
    parts=(${(s:/:)action})
    repo="${parts[1]}/${parts[2]}" # e.g. github/codeql-action/upload-sarif lives in github/codeql-action
    if [[ -z ${resolved[$repo@$tag]:-} ]]; then
      resolved[$repo@$tag]=$(gh api "repos/$repo/commits/$tag" --jq .sha)
    fi
    sha=${resolved[$repo@$tag]}
    pattern="(uses:[[:space:]]*)${action//./\\.}@${tag//./\\.}([[:space:]]*#.*)?\$"
    sed -i -E "s|${pattern}|\\1${action}@${sha} # ${tag}|" $file
    echo "pinned          $file  $action@$tag -> ${sha[1,12]}"
  done
done