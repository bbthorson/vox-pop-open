#!/usr/bin/env bash
#
# Sync apps/core-api, packages/core, packages/shared from this private repo
# (bbthorson/vox-pop) to the public mirror at bbthorson/vox-pop-core. Pushing
# to the public main triggers App Hosting to redeploy the vox-pop-core-api
# backend.
#
# Usage:
#   ./scripts/sync-public-core.sh
#
# Prerequisites:
#   - Local clone of the public repo at $VOX_POP_CORE_PATH
#     (defaults to ~/Code/personal/vox-pop-core).
#   - Push access to bbthorson/vox-pop-core. Uses HTTPS via gh-cached creds
#     by default; override with `git remote set-url core-public ...` for SSH.
#
# Mechanism: `git subtree push` extracts each subdir's history into a
# detached branch on the public remote, then we `git subtree merge` each one
# back at the right prefix on the public main. See
# docs/4b-carveout-runbook.md § "keeping the public repo in sync" for the
# manual breakdown.
#
# This script is the manual fallback. Normal flow is automatic:
# .github/workflows/sync-public-core.yml runs on every push to master that
# touches one of the synced subtrees. Keep the SUBTREES array below in
# sync with the workflow's SUBTREES env var (and its paths: filter) any
# time a new prefix gets added to the carve-out.

set -euo pipefail

PUBLIC_REPO_PATH=${VOX_POP_CORE_PATH:-$HOME/Code/personal/vox-pop-core}
PUBLIC_REMOTE_URL=${VOX_POP_CORE_REMOTE:-https://github.com/bbthorson/vox-pop-core.git}
SUBTREES=(apps/core-api apps/embed packages/core packages/shared packages/design-tokens packages/embed-ui lexicons)
PRIVATE_REPO_PATH=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)

if [[ ! -d "$PUBLIC_REPO_PATH/.git" ]]; then
    echo "✗ public repo not found at $PUBLIC_REPO_PATH" >&2
    echo "  set VOX_POP_CORE_PATH or clone:" >&2
    echo "    git clone $PUBLIC_REMOTE_URL $PUBLIC_REPO_PATH" >&2
    exit 1
fi

cd "$PRIVATE_REPO_PATH"

# Ensure the private repo has a 'core-public' remote pointing at the public mirror.
if ! git remote get-url core-public >/dev/null 2>&1; then
    echo "→ adding remote 'core-public' → $PUBLIC_REMOTE_URL"
    git remote add core-public "$PUBLIC_REMOTE_URL"
fi

for prefix in "${SUBTREES[@]}"; do
    branch="sync-${prefix//\//-}"
    echo "→ subtree push $prefix → core-public/$branch"
    git subtree push --prefix="$prefix" core-public "$branch"
done

cd "$PUBLIC_REPO_PATH"
git fetch origin
git checkout main
git pull origin main

for prefix in "${SUBTREES[@]}"; do
    branch="sync-${prefix//\//-}"
    # First-time prefix bootstrap: if the prefix doesn't exist yet in
    # public main, `git subtree merge` can't establish a merge base —
    # fall back to `git subtree add`. (See workflow file for context.)
    if [ ! -d "$prefix" ]; then
        echo "→ subtree ADD origin/$branch into $prefix (new prefix)"
        if ! git subtree add --prefix="$prefix" -m "sync: bootstrap $prefix from private master" "origin/$branch"; then
            echo "✗ subtree add failed for $prefix" >&2
            exit 1
        fi
    else
        echo "→ subtree merge origin/$branch into $prefix"
        merge_err=$(mktemp)
        err=0
        if ! git subtree merge --prefix="$prefix" -m "sync: $prefix from private master" "origin/$branch" 2>"$merge_err"; then
            # "Unrelated histories" case: the prefix was committed
            # directly to public main before subtree-sync was set up
            # (the path lexicons/ took — PR #1 on the public repo
            # added it via a normal commit, not a subtree add). The
            # `sync-${prefix}` branch has the private repo's history;
            # public main has the direct-commit history; they share
            # no ancestor. One-time bridge via the subtree merge
            # strategy + --allow-unrelated-histories. After this
            # commit lands on public main, subsequent syncs see a
            # common ancestor and behave normally.
            if grep -q "refusing to merge unrelated histories" "$merge_err"; then
                echo "→ unrelated histories detected; bridging via --allow-unrelated-histories"
                # `-Xtheirs` auto-resolves the add/add conflict when both
                # histories independently created the same file (e.g.
                # lexicons/README.md). Private is the source of truth for
                # synced subtrees, so favouring the incoming side is correct.
                # One-time only: after the bridge commit lands, future syncs
                # share a common ancestor. Mirrors sync-public-core.yml.
                if ! git merge -Xsubtree="$prefix" -Xtheirs --no-ff --allow-unrelated-histories \
                        -m "sync: bridge $prefix unrelated histories" "origin/$branch"; then
                    cat "$merge_err" >&2
                    echo "✗ bridge merge failed for $prefix — resolve manually" >&2
                    err=1
                fi
            else
                cat "$merge_err" >&2
                echo "✗ merge conflict in $prefix — resolve manually then re-run" >&2
                err=1
            fi
        fi
        # One cleanup + one exit for every failure path above. Adding a
        # new error branch only requires setting `err=1`; the cleanup
        # stays correct without per-branch duplication.
        rm -f "$merge_err"
        if [ "$err" -ne 0 ]; then
            exit 1
        fi
    fi
done

git push origin main
echo "✓ public repo synced; App Hosting will redeploy vox-pop-core-api"
