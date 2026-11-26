#!/bin/bash
# Re-measure every figure that depends on the current extractor, in an order that keeps the
# measurements apart: the corpus is mapped first, the read-only harnesses run on those graphs,
# the ablation re-extracts and restores them, and the mutation run edits sources in place, so it
# runs last and on a copy of the corpus, never on the one the others read.
#
# Steps that differ only by application run one process per application at once (each_app); the
# two maps of one application, and the two mutation runs that share its corpus copy, stay in order.
# The mutation sweep is not run here: remeasure-all.sh runs it beside this script and publishes it.
#
# Usage: remeasure.sh <work dir holding corpus/<app>>
# The work dir must not be under /tmp: macOS deletes files there it has not seen used for a few
# days, and it emptied every corpus repository's .git once during this work.
set -euo pipefail
W=$(cd "$1" && pwd)
case "$W" in /tmp/*|/private/tmp/*) echo "the work dir must not be under /tmp" >&2; exit 2;; esac
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd); TEX="$HERE/../thesis"; BEFORE="$HERE/round-two-graphs"
APPS="realworld:. alfresco:projects/aca-content ghostfolio:apps/client k8sdash:modules/web bitwarden:apps/web mifos:."
if [ -n "$(git -C "$REPO" status --porcelain -- packages)" ]; then echo "packages/ has uncommitted changes; commit before measuring" >&2; exit 2; fi
CLI="pnpm -s -C $REPO/packages/cli run uigraph --"; MAP="$CLI map"
export NODE_OPTIONS=--max-old-space-size=8192
cd "$HERE"

# Runs `$1 <app> <source dir>` for every app in $2 (all of them by default) at once, and fails when any failed.
each_app() {
  local pids=() p rc=0
  for p in ${2:-$APPS}; do "$1" "${p%%:*}" "${p#*:}" & pids+=($!); done
  for p in "${pids[@]}"; do wait "$p" || rc=1; done
  return $rc
}

# Maps one app with attribution into the corpus, then without it into noattr.
map_app() {
  # Without --out a map registers the workspace, and parallel maps would race on the registry's temporary file.
  rm -f "$W/corpus/$1/$2/uigraph.db"; $MAP "$W/corpus/$1/$2" --adapter angular --attribution --no-register > /dev/null 2>&1
  mkdir -p "$W/noattr/$1/$2"; rm -f "$W/noattr/$1/$2/uigraph.db"; $MAP "$W/corpus/$1/$2" --adapter angular --out "$W/noattr/$1/$2/uigraph.db" > /dev/null 2>&1
}

echo "== map $(git -C "$REPO" rev-parse --short HEAD)"
each_app map_app

echo "== census"
node graph-census.mjs --corpus "$W/corpus" --out results-census --tex "$TEX/generated-census.tex"
# The recorded reading of the must tier was made on the attributed graphs, so the unattributed ones are checked against it as a subset.
node graph-census.mjs --corpus "$W/noattr" --prefix CensusBase --reading-subset --out results-census --tex "$TEX/generated-census-base.tex"

echo "== anchored edges against their expansion"
pnpm -s exec tsx expansion-check.mts $(for p in $APPS; do a=${p%%:*}; s=${p#*:}; echo "$W/corpus/$a/$s/uigraph.db"; done) --tex > "$W/expansion.tex"
cp "$W/expansion.tex" "$TEX/generated-expansion.tex"

echo "== witness check of the must tier"
mkdir -p results-must/witness
# Checks one app's must edges against the independent parser's route set.
witness_app() {
  node index.mjs "$W/corpus/$1/$2" "$W/corpus/$1/$2/uigraph.db" --json "$W/C-$1.json" > /dev/null 2>&1
  node witness-check.mjs "$W/corpus/$1/$2" "$W/corpus/$1/$2/uigraph.db" --routes "$W/C-$1.json" --json "$W/wc-$1.json" > /dev/null 2>&1
  node -e "const d=require('$W/wc-$1.json');const o={};for(const k of ['edges','sitesCited','mergedSites','mustEdges','mustClean','mustUnread','destinationsChecked','mustBad','tally'])o[k]=d[k];require('fs').writeFileSync('results-must/witness/$1.json',JSON.stringify(o,null,1)+'\n')"
}
each_app witness_app
node must-witness.mjs --dir results-must/witness --tex "$TEX/generated-must-witness.tex"

echo "== ledger of the round's tier"
pnpm -s -C "$REPO" exec tsx "$HERE/must-context.mjs" --corpus "$W/corpus" --before "$BEFORE" --after "$W/corpus" --out "$HERE/results-must" --tex "$TEX/generated-must.tex"

echo "== must tier with every guard passing"
pnpm -s -C "$REPO" exec tsx "$HERE/guard-only.mjs" --corpus "$W/corpus" --out "$W/guard-only" --tex "$TEX/generated-guard-only.tex"
cp "$W/guard-only/guard-only.json" results-must/guard-only.json

echo "== why the may tier is may"
mkdir -p "$W/may-reasons"
# Maps one app with the may reasons recorded; realworld is also mapped without the flag, the
# instrument as shipped, whose graph the flagged one must equal.
may_app() {
  rm -f "$W/may-reasons/$1.uigraph.db"; UIGRAPH_MAY_REASONS=1 $MAP "$W/corpus/$1/$2" --adapter angular --attribution --out "$W/may-reasons/$1.uigraph.db" > /dev/null 2>&1
  if [ "$1" = realworld ]; then
    rm -f "$W/may-reasons/realworld.unset.uigraph.db"; $MAP "$W/corpus/realworld" --adapter angular --attribution --out "$W/may-reasons/realworld.unset.uigraph.db" > /dev/null 2>&1
  fi
}
each_app may_app
node may-reasons.mjs $(for p in $APPS; do a=${p%%:*}; echo --db $a="$W/may-reasons/$a.uigraph.db"; done) --tex "$TEX/generated-may-reasons.tex" \
  $(for p in $APPS; do a=${p%%:*}; s=${p#*:}; echo --corpus $a="$W/corpus/$a/$s/uigraph.db"; done) --unset "$W/may-reasons/realworld.unset.uigraph.db"

echo "== must tier without the route-order assumption"
pnpm -s -C "$REPO" exec tsx "$HERE/route-order.mjs" --corpus "$W/corpus" --out "$W/route-order" --tex "$TEX/generated-route-order.tex"
cp "$W/route-order/route-order.json" results-must/route-order.json

echo "== call graph resolution"
pnpm -s -C "$REPO" exec tsx "$HERE/callgraph-stats.mjs" --corpus "$W/corpus" --out "$HERE/results-callgraph" --tex "$TEX/generated-callgraph.tex"

echo "== ablation, width table and ground truth"
pnpm -s exec tsx scope-ablation.mjs --corpus "$W/corpus" --out "$W/ablation" --keep realworld --tex "$TEX/generated-ablation.tex" ${ABLATION_FLAGS:-}
pnpm -s exec tsx score-ground-truth.mjs --truth ground-truth/realworld.json \
  $(for l in owned nesting rooted outlet full class; do echo --db $l="$W/ablation/realworld.$l.uigraph.db"; done) --exact full --tex "$TEX/generated-groundtruth.tex"

echo "== mutation run, on a copy of the corpus"
rm -rf "$W/corpus-rq4"; mkdir -p "$W/corpus-rq4"
export UIGRAPH_MAP="$CLI"
# Mutates one app's own copy of the corpus, the attributed run first; the two runs share the copy, so they stay in order.
rq4_app() {
  cp -cR "$W/corpus/$1" "$W/corpus-rq4/$1" 2>/dev/null || cp -R "$W/corpus/$1" "$W/corpus-rq4/$1"
  node mutate.mjs "$W/corpus-rq4/$1" "$W/corpus-rq4/$1/$2" --attribution --quota 8 --seed 20261021 --json "results-rq4/rq4-$1-attributed.json" > "$W/rq4-$1.log" 2>&1
  node mutate.mjs "$W/corpus-rq4/$1" "$W/corpus-rq4/$1/$2" --quota 8 --seed 20261021 --json "results-rq4/rq4base-$1.json" > "$W/rq4base-$1.log" 2>&1
}
each_app rq4_app "realworld:. alfresco:projects/aca-content bitwarden:apps/web"
# rq4earlier-* are the attributed runs at 583a72c (same seed), tracked to report how far the samples overlap.
node rq4-to-latex.mjs results-rq4/rq4-realworld-attributed.json results-rq4/rq4-alfresco-attributed.json results-rq4/rq4-bitwarden-attributed.json \
  results-rq4/rq4base-realworld.json results-rq4/rq4base-alfresco.json results-rq4/rq4base-bitwarden.json \
  results-rq4/rq4earlier-realworld.json results-rq4/rq4earlier-alfresco.json results-rq4/rq4earlier-bitwarden.json > "$W/rq4.tex" 2> results-rq4/rq4-diagnostics.txt
cp "$W/rq4.tex" "$TEX/generated-rq4.tex"
node to-plots.mjs --rq4-only results-rq4/rq4-realworld-attributed.json results-rq4/rq4-alfresco-attributed.json results-rq4/rq4-bitwarden-attributed.json > "$TEX/generated-plots-rq4.tex"
# results-must/mutation-sweep.json and generated-sweep.tex come from remeasure-all.sh, which runs the
# sweep beside this script and publishes it with sweep-to-latex.mjs once it is over.
echo "== done $(date +%H:%M:%S)"
