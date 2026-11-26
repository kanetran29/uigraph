The frozen run's conduit graph (c42f220, the conduit.attr.db that heldout.sh left in the work dir) scored again
on 24 Nov 2026 with the repaired witness check, which follows a redirect the independent parser records. The
8 must edges the frozen check failed (results-sensitivity/conduit.B.json) are all links to `/`, which
`{ path: '', redirectTo: 'home' }` sends to /home. Their target is right, and the frozen check did not follow the
redirect. This is an instrument correction: the extractor and the frozen result files are unchanged.
