## What

Deletes the HTTP ways in that nothing answers any more, and makes the address map and the server's own singletons checkable (ALX-3153, slice 2; beads `madarch-64o5.218`).

- The five retired `410 Gone` routes (`/api/answer`, `/api/correction`, `/api/task-propose`, `/api/task-close`, `/api/task-run`) go with their stub handlers and the tests that only asserted the `410`.
- Twenty-four unused keys of `ADDRESSES` go; every remaining key is registered in `src/server/http.ts` and reached from `wiki/app/src`.
- `/api/fill` and `/api/fill-selected` stay two entries because the browser's own selection step calls the second one; the code says so, so it is not read as a duplicate.
- Two new architecture gates, ratcheted through `.architecture/violations.json`:
  - **`no-dead-http-routes`** — every registered route is reachable and every `ADDRESSES` key is registered; a `410` stub in the registry is a violation. The check follows the handler into the method it calls, not only the handler's own literal.
  - **`single-http-server`** — `Bun.serve` stands only in `src/server/http.ts` (with the declared allowlist), and a mounted child application is inspected rather than refused.
- Negative tests for both gates in `test/architecture-check.test.ts`: a `410` route, an orphan address key, a second `Bun.serve` each fail `bun run check`.

## Checks

In the box, before the rebase onto current `main`: `bun run check` green and 84 tests across the five requested suites. `test/fill-selection.test.ts` fails two cases with the same schema-shape mismatch on the branch's base commit — it is not this change's regression and the test was not touched.

Task: madarch-64o5.218
