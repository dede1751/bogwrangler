#!/bin/sh
# Builds what the image holds and runs it without a sign-in, on a fresh copy of your ledger. With --persistent it runs in
# the background on the ledger itself, for every device in your tailnet, with bank connections. With --demo it runs on
# an invented ledger.
set -eu
cd "$(dirname "$0")/.."
PATH=$PATH:/Applications/Tailscale.app/Contents/MacOS
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)") # a worktree has no data/ of its own
data=$main/data
user=
for folder in "$data"/users/*/; do if [ -d "$folder" ]; then user=$(basename "$folder"); break; fi; done
case ${1-} in
  '') app=build/preview port=${PORT:-8789} ;;
  --demo) app=build/demo port=${PORT:-8789} user=demo ;;
  # Always the same port, so that two servers never write one ledger.
  --persistent) app=$main/build/persistent port=8787 ;;
  *) echo "Usage: npm run preview [-- --demo | --persistent]"; exit 1 ;;
esac
[ -n "$user" ] || { echo "There is no ledger in $data/users. Try npm run preview -- --demo."; exit 1; }
pid=$(lsof -tnP -iTCP:"$port" -sTCP:LISTEN | paste -sd, -)
if [ -n "$pid" ]; then
  printf 'Port %s is in use by: %s\nStop it? [y/N] ' "$port" "$(ps -o command= -p "$pid")"
  read -r answer || echo
  case $answer in [yY]*) ;; *) exit 1 ;; esac
fi
npm run build
for old in $(echo "$pid" | tr , ' '); do
  kill "$old"
  while kill -0 "$old" 2>/dev/null; do sleep 0.1; done # it closes the ledger last
done
rm -rf "$app"
mkdir -p "$app/build"
cp -R dist "$app/"
cp build/server.mjs "$app/build/"
if [ "${1-}" != --persistent ]; then
  mkdir -p "$app/data/users/$user"
  if [ -n "${1-}" ]; then node --import tsx scripts/demo-ledger.ts "$app/data/users/$user/ledger.sqlite"
  else cp "$data/users/$user/ledger.sqlite" "$app/data/users/$user/"; fi
  ln -s "$data/maps" "$app/data/maps"
  DATA_DIR=$app/data PORT=$port exec node "$app/build/server.mjs" --dev-user "$user"
fi
url=https://$(tailscale status --json | node -p 'JSON.parse(require("fs").readFileSync(0)).Self.DNSName.replace(/\.$/, "")')
tailscale serve --bg "$port" >/dev/null # tailnet only, unlike funnel
DATA_DIR=$data PUBLIC_URL=$url PORT=$port nohup node "$app/build/server.mjs" --dev-user "$user" >"$app/server.log" 2>&1 &
curl -s --retry 20 --retry-delay 1 --retry-connrefused "http://localhost:$port/api/health" || { cat "$app/server.log"; exit 1; }
echo "Running at $url and http://localhost:$port. Its log is $app/server.log"
