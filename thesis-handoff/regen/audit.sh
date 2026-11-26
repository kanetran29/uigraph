#!/usr/bin/env bash
# generated-audit.tex: the audit of the extractor against the model (20 Nov 2026), its counts and the
# corpus census before its repairs (committed at f883f38, extractor a9d29df) and now.
. "$(dirname "$0")/lib.sh"; A=$WORK/nav-forms-2026-11-17/thesis-review; need "$A/AUDIT-20NOV.json" "$A/DECISIONS-20NOV.md"; need_commit f883f38
cd "$RO" && node audit-to-latex.mjs --before f883f38 --audit "$A/AUDIT-20NOV.json" --decisions "$A/DECISIONS-20NOV.md" --tex "$OUT/generated-audit.tex"
