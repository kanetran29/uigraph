# Reproducing the thesis figures

Every number in the thesis comes from a generated file in `thesis/generated-*.tex`. Each file
names the script that wrote it on its first line and, where it depends on the extractor, the
extractor commit on its second. The versions are stated in Chapter 4's Reproducibility subsection.

## Versions

| Item | Value |
| --- | --- |
| Extractor measured | `bf1c3da` (its source last changed there: the repairs of the audit against the model and of the review rounds that followed it, 20 to 24 November 2026: the conformance audit of 24 November and its six review rounds, rulings G30 to G45, then the held-out repairs H1 to H4 and their one review, then the final-pass fixes F1 and F5; before them, the four the comparison on Rima et al.'s subjects found at `9617ef8` and the three the end-to-end check exposed at `d34267b`). |
| Demotion-rule sweep, may-reason census | sweep at `bf1c3da`, 580 mutants; census at `bf1c3da`, graphs with the `UIGRAPH_MAY_REASONS` switch off identical (`results-may-reasons/equivalence.json`) |
| Previously evaluated extractor | `74c6908` (same tree as `c42f220`): its mifos graph is kept as `e2e-nav/results/mifos/graph-unfixed.json.gz` for the figure before the repairs |
| Harness | route-oracle 1.10.0, mutation harness 1.9.2, route-probe 1.1.0 |
| Generators | the commit that holds this file; `packages/` is unchanged since `bf1c3da` |
| Toolchain | node v24.14.0, pnpm 10.30.3, TeX Live with `latexmk` |

This repository holds the final version; its `packages/` is identical to `bf1c3da`. The commits named
here, in the generated files and in the thesis (`bf1c3da` and the earlier versions) belong to the
development history, which the author keeps and which is not published. The two scripts that read files
out of an earlier commit (`regen/audit.sh`, `regen/earlier.sh`) report `skip` without it, and `regen/audit.sh` also reads the audit
record and the rulings in the author's work directory, which are not published; their committed outputs are
the record.

Older records (the deviation files and result files) name commits from before that history was rewritten
on about 6 November 2026. The thesis prints, for each, the commit with the same message and an identical
tree (`route-oracle/commit-map.mjs`):

| Older record | Printed in the thesis |
| --- | --- |
| `a9d29df` (extractor after the repairs on Rima et al.'s subjects) | `9617ef8` |
| `2aac284` (frozen for the first Rima comparison) | `d34267b` |
| `c42f220` (frozen for the end-to-end check) | `74c6908` |
| `f17a302`, `7d109c7`, `eb9dab80` (earlier figures) | `81dfb43`, `ec41955`, `4b105ba` |
| `c8eec9b` (earlier sweep), `d40c8dc`, `cfb558a` | `9867418`, `f6ec505`, `2e68d42` |

Corpus pins (also in `route-oracle/corpus.json`):

| App | Repository | Commit | Mapped directory |
| --- | --- | --- | --- |
| realworld | gothinkster/angular-realworld-example-app | `dd99ed2` | `.` |
| alfresco | alfresco/alfresco-content-app | `b88d47f` | `projects/aca-content` |
| ghostfolio | ghostfolio/ghostfolio | `9884fa0` | `apps/client` |
| k8sdash | kubernetes/dashboard | `0ba796d` | `modules/web` |
| bitwarden | bitwarden/clients | `e40ce6f` | `apps/web` |
| mifos | openMF/web-app | `7f78179` | `.` |

## 1. Regenerate the tables (minutes)

`regen/` holds one script per generated file (`regen/<name>.sh` writes `thesis/generated-<name>.tex`) and
one command that runs them all and compares each result with the committed file (`%` provenance lines
aside); it builds the PDF only where the thesis text is present, which is not in this repository. Run `pnpm install --frozen-lockfile` at the repository root and `npm ci` in
`route-oracle` once, then:

```bash
bash thesis-handoff/regen/all.sh            # check: same / DIFF / skip / FAIL per file, then the PDF
bash thesis-handoff/regen/all.sh --write    # take the regenerated values into thesis/
```

The run tables come from `route-oracle/results-round2/final16.tgz` (the two `run-all.mjs` runs at
`bf1c3da`) and the level graphs from `route-oracle/results-ablation/ablation.tgz` (`bf1c3da`). Eight
scripts read the corpus graphs of a work directory made by section 2 (`UIGRAPH_WORK`,
default `~/personal/uigraph-work`), and six read files that cannot be committed: Rima et al.'s
reference and their tool's output (the repository has no licence) and the alfresco level graphs. A
script whose input is missing reports `skip`, not a failure. `regen/README.md` lists every script,
the table it feeds and the data it reads. On 6 November 2026 all 31 regenerable files matched the
committed ones; `generated-node-audit.tex` records extractor `4505fd2a`, which is not in the
repository, and is kept as committed.

## 2. Re-measure from the sources (hours)

Needs a work directory outside `/tmp` (macOS cleans it) holding `corpus/<app>` checkouts at the
pins above, without their dependencies installed: the static measurement reads source only, as the thesis states. The
runtime route oracle reads the applications built separately in their development configuration (`--dist-root` in
`route-probe/README.md`), and the end-to-end suites run on separate clones of the checkouts, with dependencies installed
(`e2e-nav/results/<app>/summary.txt`).

Run from the commit that holds this file: its `packages/` is identical to `bf1c3da`, and its
harness is the one that wrote the committed tables. From the repository root:

```bash
pnpm install --frozen-lockfile
cd thesis-handoff/route-oracle && npm ci
./remeasure.sh <work>                 # maps the corpus, writes census, must tier, witness check,
                                      # guard-only, route order, call graph, ablation, ground truth, RQ4
./regen-round.sh <work> <out>         # two run-all.mjs runs, writes tables, before-after, round two, plots
./post-remeasure.sh <work>            # e2e graphs and score, alfresco levels, both references, ceiling
```

All three scripts refuse to start if `packages/` has uncommitted changes. The mutation sweep (`mutation-sweep.mjs`, then
`sweep-to-latex.mjs`) is only needed if `packages/adapter-angular/src` changes. Each mutant is first run against the
one test file that killed it in the previous record (`--hints`, by default the record it overwrites) and counts as
killed only if a test there fails; otherwise the whole suite runs, so a survivor is only ever recorded from a full
run. Test workers are sized by free RAM. At `bf1c3da` the sweep took about 9 minutes. `remeasure.sh` ends in `sweep-to-latex.mjs`, which refuses a sweep recorded on
other adapter sources; run the sweep and then `sweep-to-latex.mjs` again.

The end-to-end navigation check (`e2e-nav/`) is scored from its archived logs and the
corpus graphs, both under `e2e-nav/results/<app>/`. `route-oracle/post-remeasure.sh <work>`, run after
`remeasure.sh`, writes them, scores both structural references and writes the static ceiling: `graph.json.gz` and `soundiness.json.gz` are the `graph` and `soundiness`
documents of `<work>/corpus/<app>/uigraph.db`, gzipped. The comparison graphs beside them are scored on the same
pairs: `graph-noattr.json.gz` (mapped without `--attribution` by `remeasure.sh`), `graph-rooted.json.gz` and
`graph-outlet.json.gz` (realworld: those levels from `results-ablation/ablation.tgz`; mifos:
`uigraph map <corpus>/mifos --adapter angular --attribution` with `UIGRAPH_SCOPE_LAYERS=rooted` or `outlet`, made for
Section `sec:res-earlier` after the suites were scored), and `graph-unfixed.json.gz` (the graph at `74c6908`, before the
repairs the check exposed). `node --test score.test.mjs` checks the scorer.

```bash
cd thesis-handoff/e2e-nav
node score.mjs --app realworld=results/realworld --app mifos=results/mifos \
  --tex ../thesis/generated-e2e.tex
```

To re-run the suites: copy `nav-trace.ts` into the application's `src/app/`, call
`startNavTrace(router)` once at start-up (the applied change is `results/<app>/instrumentation.diff`),
run `collector.mjs` on 127.0.0.1:4599, and run the application's own Playwright suite with one
worker. Realworld (`dd99ed2`, submodule `ffbd690`) uses `--grep-invert @security` against the
public backend, which is not pinned. Mifos (`7f78179`) needs `docker compose -f
docker-compose.e2e.yml up -d db fineract` and the projects `setup` and `chromium`; the exact
commands and environment are in `results/mifos/summary.txt`.

The may-reason census (`generated-may-reasons.tex`) is a step of `remeasure.sh` ("why the may tier is may"): it maps
the corpus again with `UIGRAPH_MAY_REASONS=1`, a measurement switch that adds `reasons` to may witnesses and changes
nothing else, checks that the graphs with `reasons` removed equal the corpus graphs, and runs `may-reasons.mjs`.
Run it with bash: the `$APPS` loops rely on word splitting, which zsh does not do.

The second structural reference (`generated-groundtruth-alfresco.tex`; protocol `route-oracle/ground-truth/ALFRESCO-PROTOCOL.txt`):
map `projects/aca-content` of the alfresco pin with `uigraph map <dir> --adapter angular --attribution --out <level>.db` at
`bf1c3da`, with `UIGRAPH_SCOPE_LAYERS=<level>` for each of owned, nesting, rooted, outlet and class (none for full), then

```bash
cd thesis-handoff/route-oracle
pnpm -s exec tsx score-ground-truth.mjs --truth ground-truth/alfresco.json --prefix GTAlf \
  $(for l in owned nesting rooted outlet full class; do echo --db $l=<dir>/$l.db; done) \
  --tex ../thesis/generated-groundtruth-alfresco.tex --json <dir>/gt-alfresco.json
```

The realworld reference is scored the same way from the ablation DBs, with `--json <dir>/gt-realworld.json`.

The earlier-work restrictions (`generated-earlier-work.tex`):

```bash
cd thesis-handoff/route-oracle
node earlier-work.mjs --dir <final16>/fin --apps realworld,alfresco,ghostfolio,k8sdash,bitwarden,mifos \
  --tex ../thesis/generated-earlier-work.tex
```

The static ceiling (`generated-ceiling.tex`, Table `tab:ceiling`) joins the author's class for every remaining miss,
recorded in `route-oracle/ceiling-classes.json`, to the two scorers' output; it refuses a miss without a class and a
class without a miss:

```bash
cd thesis-handoff/route-oracle
node ceiling.mjs --classes ceiling-classes.json \
  --gt realworld=<dir>/gt-realworld.json --gt alfresco=<dir>/gt-alfresco.json \
  --e2e realworld=../e2e-nav/results/realworld --e2e mifos=../e2e-nav/results/mifos \
  --tex ../thesis/generated-ceiling.tex
```

The held-out check (`heldout/`, the further applications of Chapter 5) is written by `regen/heldout.sh` into
`generated-heldout.tex`; its scripts and results are in `heldout/` and are run as `heldout/heldout.sh` and
`heldout/heldout-to-latex.mjs` describe.

## 3. The thesis text

The thesis text is not in this repository. `regen/` and the scripts above write the generated files into
`thesis/`, which is where the text reads them from.

## Historical tables

Three groups are printed as records of an earlier instrument: the first-round node audit
(`generated-node-audit.tex`; it records extractor `4505fd2a`, which is absent from the
repository), the earlier instrument and the round's own must tier (`generated-earlier.tex`, read
by `earlier-instrument.mjs` from the development history at `81dfb43` and `ec41955`), and the runtime scope and route
checks (`route-probe/results/`, made on 29 and 30 October; the route check records no extractor
commit). The route check is compared again with the final graph by `route-probe/final-check.mjs`
(`generated-probe-final.tex`), from that reading and `route-probe/results-final/`, which
`post-remeasure.sh` rewrites.
