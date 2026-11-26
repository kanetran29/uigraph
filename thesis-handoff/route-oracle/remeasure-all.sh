#!/bin/bash
# The whole re-measure at the current commit: remeasure.sh, regen-round.sh and post-remeasure.sh in
# the order they share the corpus graphs, with the mutation sweep and Rima et al.'s subjects beside
# them. The sweep edits only a scratch copy of the adapter and the Rima maps their own work dir, so
# neither touches what the corpus steps read or write; the sweep's test workers are sized by free RAM
# before each mutant (ram-workers.mjs), so it yields to the maps when they run.
# Each step's exit is recorded in <log dir>/status. A corpus step runs only if the one before it
# succeeded, since it would otherwise read the previous run's outputs; the sweep is published only if
# it succeeded; the script exits non-zero when any step failed.
#
# Usage: remeasure-all.sh <work dir holding corpus/<app>> <log dir>
set -u
if [ $# -ne 2 ]; then echo "usage: remeasure-all.sh <work dir holding corpus/<app>> <log dir>" >&2; exit 2; fi
W=$(cd "$1" && pwd) || exit 2
mkdir -p "$2" || exit 2
L=$(cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE" || exit 2
# Appends one line to the status file.
note() { echo "$* $(date)" >> "$L/status"; }
# Runs a step with its output in <log dir>/<name>.log, records its exit and returns it.
step() { local name=$1; shift; "$@" > "$L/$name.log" 2>&1; local rc=$?; note "$name exit $rc"; return $rc; }
ok=0

note "start $(git -C ../.. rev-parse --short HEAD)"
( step sweep node mutation-sweep.mjs --shards 4 ) & SWEEP=$!
# Rima et al.'s subjects, mapped with this extractor into graphs-repaired; independent of the corpus.
( RIMA_OUT=../rima/graphs-repaired RIMA_PREFIX=RimaRep step rima bash ../rima/map.sh "$W/rima" "$W/rima/softscanner_fa" ) & RIMA=$!
step remeasure bash ./remeasure.sh "$W" && step regen-round bash ./regen-round.sh "$W" "$L/round" && step post-remeasure bash ./post-remeasure.sh "$W" || { ok=1; note "corpus steps stopped at the first failure"; }
wait "$RIMA" || ok=1
if wait "$SWEEP"; then step sweep-tex node sweep-to-latex.mjs --tex ../thesis/generated-sweep.tex || ok=1; else ok=1; fi
note "done"
exit $ok
