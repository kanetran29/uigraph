# The all-screens level: the extractor change it needs

`scope-ablation.mjs --all-screens` measures a ceiling level beside the ladder: the full analysis, and
every site the reader emits but no rule places goes to every screen. It runs the extractor with
`UIGRAPH_SCOPE_LAYERS=all` and reads the ledger of the result like any other level. The harness side
is done and tested (`harness.test.mjs`, "post hoc: the ladder ..."). The extractor does not implement
the level yet, and `packages/` is not touched here.

## Why the harness cannot make it from the graphs

The AI analyst's ceiling (a separate AI session; 361 of 454 attribution-class constructs recovered, at extractor 5d9f5ec)
recovers 30 more than the full level (331): 22 shared-component constructs of an unplaced origin
(`o_*` node, an edge that is in the full graph and could be re-sourced at the shell from the graph
alone) and 8 service-class constructs that are `ATTRIBUTION_SERVICE` at the full level, that is,
sites the reader reads in a class nothing reaches and that leave **no edge at all**. The target of
those 8 is in no graph and in no ledger, only in the extractor's reader. A harness that re-sourced the
unplaced edges alone would print 353 and call it the ceiling, and the shares built on it (91.7 %,
83.4 %, 80.3 %) would be wrong without any sign of it, so it does not try.

When the extractor ignores `UIGRAPH_SCOPE_LAYERS=all` (today it runs the full analysis for any value
it does not know), the all-screens graph equals the full graph on every application and
`scope-ablation.mjs` refuses with a message naming this file.

## The change (packages/adapter-angular/src/extract.ts)

Taken from the analyst's `FABLE_ALL` simulation (`rq3-estimates-2026-11-22/scripts/patch-sim.py`),
without the `FABLE_PE` part. It applies cleanly to 77fbd74 (`git apply --check` passes):

```diff
@@ -1184,6 +1184,8 @@
     // its mechanisms and needs each one extracted on the same corpus. Unset, or set to
     // anything else, means the full analysis, which is the only configuration shipped.
     const layers = process.env.UIGRAPH_SCOPE_LAYERS
+    // The all-screens ceiling: the full analysis, and every site it reads but no rule places goes to every screen (the shell).
+    const allScreens = layers === 'all'
     const scopes = attributeScopes(project.getSourceFiles(), routes, projectDir,
       layers === 'owned' || layers === 'nesting' || layers === 'rooted' || layers === 'outlet' || layers === 'class' ? layers : 'full', hiddenAbove)
     soundiness.push(...scopes.notes)
@@ -1364,6 +1366,7 @@
         continue
       }
       const lost = rest.filter((t) => joinScreens.size === 0 && unseenScreens(t).length === 0)
+      if (allScreens && lost.length > 0) { const before = edges.length; emitTargets(SHELL_NODE_ID, lost, file, true, true); shellEdges += edges.length - before }
       if (lost.length > 0) {
         // An effect that reaches here is unplaced, not known to be unused.
         const where = !isEffect ? 'a class nothing in the application injects; its scope is empty'
@@ -1376,7 +1379,6 @@
         for (const [i, s] of [...screens].sort().entries()) emitTargets(s, [t], file, i === 0, true)
       }
     }
-    if (shellEdges > 0 && edges.some((e) => e.from === SHELL_NODE_ID)) nodes.push({ id: SHELL_NODE_ID, route: null, componentPath: null, label: 'application shell (every screen)', kind: 'scope', scope: { kind: 'top' } })
 
     // An edge needs both ends. The `u_<screen>` sink supplies a destination the run time owns;
     // this supplies a SOURCE the analysis could not place. A component that no route renders
@@ -1391,6 +1393,7 @@
       if (ts.length === 0) continue
       const file = relative(projectDir, c.file)
       // Two unplaced components of one class name in different files keep separate origins (SCOPE-13).
+      if (allScreens) { const before = edges.length; emitTargets(SHELL_NODE_ID, ts, file, true, true); shellEdges += edges.length - before; continue }
       const named = `o_${c.className ?? file.replace(/[^\w]/g, '_')}`
       const id = nodes.some((n) => n.id === named && n.componentPath !== file) ? `${named}__${file.replace(/[^\w]/g, '_')}` : named
       if (!nodes.some((n) => n.id === id)) {
@@ -1398,6 +1401,7 @@
       }
       emitTargets(id, ts, file, true, true)
     }
+    if (shellEdges > 0 && edges.some((e) => e.from === SHELL_NODE_ID)) nodes.push({ id: SHELL_NODE_ID, route: null, componentPath: null, label: 'application shell (every screen)', kind: 'scope', scope: { kind: 'top' } })
   }
 
   if (opts.controls) {
```

What it does, in the three places:

1. `allScreens` is `UIGRAPH_SCOPE_LAYERS === 'all'`. The scope analysis still runs at `full`.
2. A navigation read in a non-component class that no screen reaches (`lost`, the case that today
   only records an `unattributed-non-component` note) is emitted from the shell node, which every
   screen is a member of.
3. A component no route reaches (today an `o_<Class>` unplaced origin) is emitted from the shell node
   instead. The shell node is pushed after this loop, because this loop can now be what creates its
   first edge.

Unset, or any other value, nothing changes: the three additions are guarded by `allScreens`.

## What to add when it is applied

- An extractor test in `attribute.test.ts` next to the `UIGRAPH_SCOPE_LAYERS` ones: a service that no
  component injects and a component no route renders, each with a literal `navigate`, must give edges
  from the shell at `all` and `unknown`-kind origin edges at `full`.
- Nothing in the harness: `final-measure.sh` turns `--all-screens` on when `extract.ts` contains
  `layers === 'all'`.
- Expected at 5d9f5ec (from the analyst's report): recovered 361 of 454, placed 454, the attribution
  share of it 91.7 % pooled, 83.4 % per-application median, 80.3 % without mifos.
