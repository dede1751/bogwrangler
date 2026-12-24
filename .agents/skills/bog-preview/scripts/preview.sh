#!/bin/sh
# Copies the working tree into a folder, builds it there and serves it on a made-up ledger. Run it again after a change:
# sources are copied over and rebuilt, and the preview's own ledger stays. Never touches this checkout's private/ or .env.
set -eu
target=${1:?Usage: preview.sh <folder outside the repo> [port]}
port=${2:-8789}
repo=$(cd "$(dirname "$0")/../../../.." && pwd)
mkdir -p "$target"
target=$(cd "$target" && pwd)
case "$target/" in "$repo"/*) echo "Choose a folder outside $repo" >&2; exit 1 ;; esac

cd "$repo"
# Tracked and new files, without what .gitignore keeps out: ledgers, statements, maps and .env.
git ls-files -co --exclude-standard | while IFS= read -r file; do [ -e "$file" ] && printf '%s\n' "$file"; done |
  tar -cf - -T - | tar -xf - -C "$target"
ln -sfn "$repo/node_modules" "$target/node_modules"
cd "$target"
[ -d private ] || node --import tsx .agents/skills/bog-preview/scripts/demo-ledger.ts
npm run build
PORT=$port exec npm start
