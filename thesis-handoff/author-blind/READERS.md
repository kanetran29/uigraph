# Blind reading of 39 navigation claims: instructions for reader rN

Thank you for reading. You are **reader rN**; that is the only name used for you. Your answers and
reasons will be published with the thesis under rN only, so do not write your name, or a path from
your own computer, anywhere in them.

**The task.** Each of the 39 items shows a construct in an Angular application (highlighted in a
source excerpt), the screen it is claimed to lead to, and the screens it is claimed to be on. You
decide from the source code whether the claim holds. Some claims hold and some do not; the sheet
does not say which or how many. Reading only: you need not build or run any application.

**Start.** You need Node.js 18 or later. Unzip the package (on Windows to a short path such as
`C:\rN`, since some source paths are long), open a terminal in the folder `rN` and run:

    node serve.mjs --sheet must-sheet.json --verdicts must-verdicts-rN.json --port 4620

Open <http://127.0.0.1:4620>. Your first answer creates `must-verdicts-rN.json` in that folder;
each answer saves the moment you give it, with its time. You can stop
(Ctrl+C) and continue later with the same command; your answers stay. You may change an answer
until you hand in. Plan for a few hours, in as many sittings as you like.

**The source.** Open the files in any editor, from `sources/` in the package. Paths on the sheet
are relative to each application's directory:

| Application on the sheet | Directory |
| --- | --- |
| realworld | `sources/realworld/` |
| k8sdash | `sources/k8sdash/modules/web/` |
| bitwarden | `sources/bitwarden/apps/web/` (shared code in `sources/bitwarden/libs/`) |
| mifos | `sources/mifos/` |

Follow whatever the decision needs: templates, components, routing modules, services.

**Per item**, the page asks two questions, each yes / no / unsure, and one line of reason:

1. "Does triggering it go to *target*?"
2. "On every listed source screen, is it always shown and is the navigation never stopped (no
   template condition, guard, resolver or canDeactivate)?"
3. The reason: what you read to decide (file and line as the sheet writes them, the guard or
   condition).

A screen is a route path as the application's routing configuration defines it. A route parameter
(`:id`) may take any value, a relative link resolves from the screen it is on, and a redirect
counts. Answer unsure when the source does not settle a question. When an item has more than six
source screens, the page names six and says how many more; the full list is the item's `sources`
in `must-sheet.json` (search it for the item's file and line).

**Rules.** These are what make your answers count; please keep all of them.

- Decide from the source in `sources/` only.
- Do not open the uigraph repository (on GitHub or anywhere else), the thesis or its PDF, any
  `*-verdicts.json` file other than your own, any `*-comparison.json` file, or
  `route-oracle/results-must/`. Do not search the web for the thesis or the tool.
- Do not use AI assistants (chat tools, Copilot or editor AI) to read the code or answer.
- Do not discuss the items with the other reader or with the author until both answer files have
  been handed in. The author can help with the setup, never with an item.
- Answer only in the page; do not edit the answer file by hand.

**Before you start**, send the author one message saying: whether you have seen uigraph, this
thesis or its results before (a talk, the repository, a draft); how much Angular you have used; how
you know the author; and whether you receive anything for the reading. It is recorded without your
name.

**Hand in.** When the bar at the top shows 39 / 39 complete, stop the server and send
`must-verdicts-rN.json` to the author as it is, with its SHA-256 from

    node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('must-verdicts-rN.json')).digest('hex'))"

and one line confirming you kept the rules above (or saying which one you did not). Keep your copy
until the thesis is graded. The file is committed unchanged before anything is compared.
