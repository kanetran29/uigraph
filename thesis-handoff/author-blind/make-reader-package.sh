#!/usr/bin/env bash
# Builds the packaged copy a second reader works from (PROTOCOL.md, Second readers): serve.mjs, the
# must sheet and the reader instructions, and under sources/ the corpus applications the sheet draws
# on, exported by git archive at the commits of route-oracle/corpus.json. git archive takes tracked
# files only, so no .git, uigraph.db or result goes in; nothing else from the repository does
# either, and no answer file (serve.mjs creates it at the first answer). It refuses unless the files
# it copies are committed unchanged, and prints the commit and the zip's SHA-256 for PROTOCOL.md.
# The zip is written outside the repository; its top folder is short (rN) for Windows path limits.
#
# Usage: bash make-reader-package.sh r2|r3 [out-dir]   (default: $UIGRAPH_WORK/second-readers)
set -euo pipefail
r=${1:-}
case $r in r2|r3) ;; *) echo "usage: make-reader-package.sh r2|r3 [out-dir]" >&2; exit 1;; esac
here=$(cd "$(dirname "$0")" && pwd)
work=${UIGRAPH_WORK:-$HOME/personal/uigraph-work}
out=${2:-$work/second-readers}
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Library/Developer/CommandLineTools ]; then export DEVELOPER_DIR=/Library/Developer/CommandLineTools; fi
cd "$here"
for f in serve.mjs must-sheet.json READERS.md make-reader-package.sh ../route-oracle/corpus.json; do
  git ls-files --error-unmatch "$f" > /dev/null 2>&1 && git diff --quiet HEAD -- "$f" \
    || { echo "refused: commit $f unchanged before packaging" >&2; exit 1; }
done
stage=$out/$r
rm -rf "$stage" "$out/must-sheet-$r.zip"; mkdir -p "$stage/sources"
cp serve.mjs must-sheet.json "$stage/"
sed "s/rN/$r/g" READERS.md > "$stage/READERS.md"
node -e '
const corpus = require(process.argv[1]).repos
for (const app of new Set(require(process.argv[2]).items.map((i) => i.app))) console.log(app, corpus.find((c) => c.slug === app).sha)
' "$here/../route-oracle/corpus.json" "$here/must-sheet.json" | while read -r app sha; do
  git -C "$work/corpus/$app" archive --prefix="sources/$app/" "$sha" | tar -x -C "$stage"
done
(cd "$out" && zip -qr "must-sheet-$r.zip" "$r")
echo "package $out/must-sheet-$r.zip from commit $(git rev-parse --short HEAD), sha256 $(shasum -a 256 "$out/must-sheet-$r.zip" | cut -d' ' -f1)"
