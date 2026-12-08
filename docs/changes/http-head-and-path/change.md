# A HEAD is no write, and one path is judged in one form

Change: http-head-and-path
Base: 94c104c219cc5f6c32ce085630588ebdfdcf208e
Tasks: madarch-64o5.217
Kind: no-behavior

## Intent

The review of the Hono migration (PR #534, `http-routing-hono`): the framework answers a `HEAD` with the
path's `GET` route and hands the handler the original `HEAD` method, so a handler that reads under `GET`
and writes under every other method would write on a check — `HEAD /api/reset` removed the graph and the
generated pages on a product where a reset is allowed — and the change stream opened a subscription and a
timer no reader could end. The refusal beside the routes also judged the path in a second form: the
framework matched the path with its percent escapes read while `notFound` compared the raw pathname, so a
wrong method on `/api/%73tatus` answered 404 where `/api/status` answered 405.

After this change no registered route answers `HEAD`: it is the 405 the hand-written table gave, with the
same `allow` and the same message. The home's pages and the app's files, which no route is registered for,
still answer it. The path is judged in the one form the framework matches it in, percent escapes read, so a
route and the 405 or 404 beside it never judge two spellings of one path.

## Out of scope

The routing decision stands (`docs/decisions/0042-http-routing-with-hono.md`): Hono carries both apps and
`route(method, path, handler)` stays the one registration on the API app. No route is added, removed or
re-addressed, `/graphql` stays the one read API, and nothing a reader reaches changes.

## Rationale

Hono's `HEAD` handling is the standard one — the GET route, answered without a body — but this server's
handlers are written against the method they were registered for: the reset reads under `GET` and writes
under everything else, the settings read under `GET` and write under `POST`, and the change stream returns a
body only a reader can end. A `HEAD` that reached them would either write on a check or leak a subscription
and its timer. The review's rule is that a `HEAD` may keep the framework's answer only where it cannot
reach a write, a reset or a subscription; refusing it on every registered route does that in one place, and
it is the answer the hand-written table gave before the migration, so no client sees a change.

The path form is the framework's too: `getPath` decodes the percent escapes before matching, so the refusal
must read the same form or the 405 and the 404 speak about two different paths. The gate that reads the
server's routes (`graphql-only-reads`) likewise reads the two ways a route could still answer unread: a
child app mounted with `app.route(...)`, and the products home's own registrations.

## Preserved contracts

- server/explains: test

## Coverage

- server/explains: test

## Where it is seen

Kind: internal
Place: `src/server/http.ts`, `src/server/knowledge.ts` and the route gate in `scripts/check/architecture/`
Reason: nothing a person reaches changes: the same addresses answer the same pages, API answers and refusals, and a `HEAD` answers what it answered before Hono.

1. Ask a served product's wiki for `HEAD /products/shop/api/reset`: the answer is the 405 naming `GET` and `POST`, and the product's pages, store and plan are untouched.
2. Run `bun run check`: the route gate refuses a route registered on the API app outside `route(...)`, a child app mounted with `app.route(...)`, and a products-home address outside the home's kept list.

## Blocking questions

None.

## Design and decisions

`docs/decisions/0042-http-routing-with-hono.md` and `docs/changes/http-routing-hono/change.md`.

## Acceptance evidence

- `test/http-head.test.ts`: `HEAD` on the reset route answers 405 with `allow: GET, POST` and the reset plan is what it was; `HEAD` on the settings routes answers 405; `HEAD` on the change stream answers 405 and the stream still opens for a reader; the home's pages and the app's files still answer `HEAD`; `/api/%73tatus` is `/api/status` for the route and for the 405 beside it, and an escaped unknown path is the 404 its escape spells.
- `test/architecture-check.test.ts`: a child app mounted with `app.route(...)` is refused, a products-home address outside the kept list is refused, and a kept home address passes.
- `bun run check` and the server's suites are green on the branch.

## DONE WHEN

No registered route answers `HEAD` and a `HEAD` on the reset, settings and event routes answers the 405 the hand-written table gave; the refusal judges the path the router matched; the route gate reads `app.route(...)` and the products home; `bun run check` and the server's suites are green on the branch.
