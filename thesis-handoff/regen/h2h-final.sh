#!/usr/bin/env bash
# generated-h2h-final.tex: the post hoc fourth pass of the head-to-head (the final extractor's graphs), macros
# HHFinal*, from the readings in rima/head2head/results-v4. The frozen result stays in generated-h2h.tex.
. "$(dirname "$0")/lib.sh"
cd "$H/rima/head2head" && node score.mjs --reading results-v4/reading.json --strata results-v4/strata.json \
  --raw results/raw.json,results-v2/raw-new.json,results-v4/raw-new.json --corrections results/corrections.json \
  --prefix HHFinal --causes results-v4/causes.json --json "$SCRATCH/score.json" --tex "$SCRATCH/h2h-final.tex" > /dev/null
{ echo '% Post hoc: fourth pass on the final extractor (rima/head2head/DEVIATIONS.txt, results-v4/README).'; cat "$SCRATCH/h2h-final.tex"; } \
  > "$OUT/generated-h2h-final.tex"
