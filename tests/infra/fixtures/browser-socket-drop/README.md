# Browser socket drop — recorded stage output (verbatim)

These files are byte-for-byte copies of a real failing full-suite browser stage,
kept unedited as the drop-shape ground truth for **RISE-0MX5YLCIJ0051J4N**
("Route `tce-main-street`'s browser gate through the retry runner and bump
sibling `core` pins past `8b8261c9`").

| Field | Value |
| --- | --- |
| Recorded by | `tce-the-rising` work item RISE-0MX4QPZJN0053X0S |
| Source cache entry | `.worklog/cache/3945fcc58062dc3202d9b2b5ec423fc2/` (tce-the-rising) |
| Source work tree | `wl-RISE-0MX4JCQJO0000ZM6-pin-face-off-badge-and-hit-attribution-r` |
| Would-be-commit tree | `082912b6f9ad59e0bed90f2cbcc810be5f1fd564` |
| Command | `npx vitest run --project browser tests/the-rising/the-rising-interaction.browser.test.ts tests/the-rising/the-rising-smoke.browser.test.ts` |
| Stage outcome | exit 1, 9.91 s, `Test Files   (2)` / `Tests  1 passed (237)` / `Errors  1 error` |

`stdout.txt` and `stderr.txt` are the recorded streams; `metadata.json` is the
cache entry's own metadata, carried so the provenance (command, fingerprint,
git state) travels with the fixture.

The drop is a **transport** close emitted by the Vitest browser provider, not a
port collision: Vitest had already incremented the browser API port
(`63315 → 63316 → 63317`) before the socket closed 9.9 s into the run. The shape
is provider-level, so it is the same failure this repo's gate sees when a
browser stage loses its socket under host contention — which is why
`tests/infra/browser-suite-retry-routing.test.ts` feeds these exact bytes to the
shipped suite parser and gate classifier. Do not "fix" these files to look
tidier — they are the regression's recorded ground truth.
