#!/usr/bin/env bash
# Run after building. Test the same archives that npm will receive.
set -euo pipefail
out=${1:?Pass an empty directory for the three tarballs}
mkdir -p "$out"
out=$(cd "$out" && pwd)
version=$(node -p "require('./packages/cli/package.json').version")
if [[ -n ${RELEASE_TAG:-} && "$RELEASE_TAG" != "v$version" ]]; then
  echo "Expected v$version, got $RELEASE_TAG" >&2
  exit 1
fi
for pkg in core instruments cli; do
  test "$(node -p "require('./packages/$pkg/package.json').version")" = "$version"
  (cd "packages/$pkg" && pnpm pack --pack-destination "$out")
done

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
echo '{"private":true}' >package.json
npm install --ignore-scripts --no-audit --no-fund "$out"/*.tgz
test "$(npx --offline instrum --version)" = "$version"
npx --offline instrum wizard --help
npx --offline instrum styles --json >styles.json
npx --offline instrum skills install
test -s .agents/skills/instrum-music/SKILL.md
