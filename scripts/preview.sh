#!/bin/sh
# Builds what the image holds into build/preview/ and runs it there, without a sign-in, on a fresh copy of your ledger.
set -eu
cd "$(dirname "$0")/.."
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)") # a worktree has no private/ or maps/ of its own
ledger=$(ls "$main"/private/users/*.sqlite | head -1)
port=${PORT:-8789}
pid=$(lsof -tnP -iTCP:"$port" -sTCP:LISTEN | paste -sd, -)
if [ -n "$pid" ]; then
  printf 'Port %s is in use by: %s\nStop it? [y/N] ' "$port" "$(ps -o command= -p "$pid")"
  read -r answer || echo
  case $answer in [yY]*) ;; *) exit 1 ;; esac
  kill $(echo "$pid" | tr , ' ')
fi
npm run build
rm -rf build/preview
mkdir -p build/preview/build build/preview/private/users
cp -R dist build/preview/
cp build/server.mjs build/preview/build/
cp "$ledger" build/preview/private/users/
ln -s "$main/maps" build/preview/maps
PORT=$port exec node build/preview/build/server.mjs --dev-user "$(basename "$ledger" .sqlite)"
