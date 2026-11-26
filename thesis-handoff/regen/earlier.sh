#!/usr/bin/env bash
# generated-earlier.tex: the earlier instrument's figures, read out of git at 81dfb43 and ec41955 (f17a302 and 7d109c7 in older records).
. "$(dirname "$0")/lib.sh"; need_commit 81dfb43 ec41955
cd "$RO" && node earlier-instrument.mjs --tex "$OUT/generated-earlier.tex" > /dev/null
