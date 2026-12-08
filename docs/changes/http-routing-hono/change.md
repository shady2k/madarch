# The server's routes are Hono's, over Bun's own server

Change: http-routing-hono
Base: 94c104c219cc5f6c32ce085630588ebdfdcf208e
Tasks: madarch-64o5.216
Kind: no-behavior

## Intent

The owner's hard rule (2026-12-07, ALX-3153): a hand-written implementation is
refused where a mature library exists. The server answered its requests through
its own router — a `Route[]` table in `src/server/http.ts`, a hand-written match
over the path and the method that built each 405 and 404 answer, and a second
hand-written chain for the products home (`/`, `/assets`, `/fonts`, each product
under `/products/…/`). Two routers in one file meant two places to change
for one new address, and the route table was readable by the architecture check
only because it was written as object literals.

After this change `Hono` carries both routers and `Bun.serve` still serves. One
API route is one `route(method, path, handler)` registration; the framework owns
the matching, the method dispatch and the table; the products home forwards
`/products/…/` from its own app to that product's app. The request frame
that is this server's observability — the watchdog, the trace span, the one log
line, the protocol header and gzip — stays exactly as it was.

## Out of scope

The dead `410 Gone` routes and the `ADDRESSES` cleanup named in ALX-3153, the
`src/writer/` removal, the MCP registry work of ALX-3151, the UI pages, and
anything the server answers: no route is added, removed or changed in meaning.

## Rationale

Hono is the HTTP framework for Bun's own server: it owns the routing, the method dispatch and the
route table, and its `notFound` and `onError` hooks keep the named 404/405 and the 500 this layer
already answered. The request frame that surrounds it — the watchdog, the trace span, the one log
line, the protocol header and gzip — is this server's own observability rather than routing, so it
stays a thin layer around the app. The alternative, keeping the hand-written table, would leave
every rule about methods, path families and refusals ours to keep correct, which is exactly what
the owner's rule refuses.

## Preserved contracts

- server/serves-wiki: a product folder still serves that product's wiki, its pages read from the product's working tree and the app's built files, the products home still lists its products and opens each under its own prefix with the same rewrites and the same `madarch-last-product` cookie, and an address the home does not serve answers the same home page.
- server/explains: the refusal shapes are unchanged — `{"error": {"message", "field"?, "accepted"?}}` with 400, 404, 405, 409 and 413, the wiki's flat `{"message"}` beside that envelope, the `allow` header on a 405, and the offered-routes list, in registration order, on a 404 outside the API paths.
- server/protocol: every answer still carries the protocol version, and the request's watchdog record, its trace span (with `http.route`) and its one log line are unchanged.
- product-wiki/app: the app's built files and the home's assets and fonts still answer under their own addresses, with the same gzip negotiation and the same prefix rewriting of an app shell's absolute references.
## Coverage

- server/serves-wiki: test
- server/explains: test
- server/protocol: test
- product-wiki/app: test

## Where it is seen

Kind: internal
Place: `src/server/http.ts`, its Hono apps and the architecture check that reads their routes
Reason: nothing a person reaches changes: the same addresses answer the same pages, API answers and refusals, and the routing, its 405/404 answers and its route table move from hand-written code to the framework.

1. Open a served product's wiki and its products home, and press through the pages and their API answers: every address answers as it did before, with the same refusal text and status for one that is unknown or asked with the wrong method.
2. Run `bun run check`: the architecture check reads the one `route(...)` registration and refuses a route outside the kept list, an unreadable path or method, and a route registered on the API app outside the helper.

## Blocking questions

None.

## Design and decisions

`docs/decisions/0042-http-routing-with-hono.md`.

## Acceptance evidence

- `HEAD` takes no route: it is the 405 the hand-written table gave, with the same `allow`. The framework answers a
  `HEAD` with the path's GET route and hands the handler the original `HEAD` method, so a handler that reads under
  GET and writes under every other method (the reset) would write on a check, and the change stream would open a
  subscription and a timer no reader can end. The home's pages and the app's files still answer `HEAD`, because no
  route is registered for them.
- The path is judged in the one form the framework matches it in, percent escapes read: `/api/%73tatus` is
  `/api/status` for the route and for the 405 or 404 beside it alike, never a route for the one and an unknown path
  for the other.
- `bun run check`: `tsc --noEmit`, the architecture check (395 findings, all
  listed), the UI, catalogue, workflow, slow-test, quarantine and test checks
  pass.
- The targeted suites above run green; the two failures met on this machine
  (`test/product-daemon.test.ts` "a doubled slash under a product mount",
  `test/catalogue-starter-kinds.test.ts` kind count) and the quarantined
  `test/live-agent-usage.test.ts` fill fail the same way on the branch's base
  commit, without this change.

## DONE WHEN

The server answers every request through Hono over `Bun.serve`, the route gates
read the one registration helper and still refuse a second surface, and
`bun run check` and the server's suites are green on the branch.
