# 0042. Hono owns the HTTP routing, over Bun's own server

Status: accepted under the owner directive (ALX-3153, 2026-12-07)
Date: 2026-12-07
Task: ALX-3153 (madarch-64o5.6, madarch-64o5.7)

## Context

The server's HTTP layer grew its own router: a `Route[]` array in
`src/server/http.ts`, a hand-written match over the path and the method, and a
second hand-written chain for the products home (`/`, `/assets`, `/fonts`, each
product under `/products/<folder>/`). Two routers in one file meant two places
to change for one new address, a 405/404 answer built by hand, and a route
table the architecture check could only read because it was written as object
literals.

The owner's hard rule (2026-12-07): a hand-written implementation is refused
where a mature library exists. The routing, the method dispatch and the route
table are exactly that — Hono is the framework for Bun's own server, and it is
already the shape the app's client expects.

## Considered options

1. Keep the hand-written router: no dependency, but every rule about methods,
   path families and the 405 answer stays ours to keep correct.
2. `Hono` over `Bun.serve`: routing, method dispatch and the route table come
   from the framework; the request frame (watchdog, trace, one log line, the
   protocol header, gzip) stays a thin layer around it.
3. A larger framework (Express, Fastify): Node-first, heavier, and its adapters
   put a second server implementation under Bun.

## Decision

`Hono` (pinned `hono@4.13.23`) carries both routers, and `Bun.serve` still
serves. `createHandler` builds one app: every way in is one
`route(method, path, handler)` registration, the handlers keep returning a
`Handled` (the answer beside what its log line names), and Hono's own
`notFound` and `onError` keep the named 404/405 and the 500 the layer already
answered. The products home is its own small Hono app: the home page, the app's
built files, the products the selector offers, and each product's wiki
forwarded from `/products/<folder>/…` to that product's app.

The one rule about routes the architecture check held is kept and moved to the
new shape: `graphql-only-reads` and `route-aliases` read the `route(...)`
registrations from the syntax tree, and a route registered on the API app
outside that helper is itself a violation, so a second surface cannot slip past
the check. The products home's app is read the same way against the home's kept
list (`ALLOWED_HOME_ROUTES`), and a child app mounted on either app with
`app.route(...)` is refused whole: the routes it carries would otherwise answer
without a rule reading them.

Behaviour is unchanged. The framework answers a `HEAD` with the path's `GET`
route and hands the handler the original `HEAD` method, so a handler that reads
under GET and writes under every other method would write on a check, and the
change stream would open a subscription and a timer no reader can end. The
server therefore refuses `HEAD` on every registered route with the 405, the
`allow` and the message the hand-written table gave; the home's pages and the
app's files, which no route is registered for, still answer it. The path is
judged in the one form the framework matches it in, percent escapes read, so a
route and the 405 or 404 beside it never judge two spellings of one path.

## Consequences

- A new route is one registration; the framework owns the matching, the method
  dispatch and the table.
- The check that reads the route table reads calls rather than an object
  literal: it must name the helper (`route(...)`), and the API app's routes are
  refused outside it.
- Hono is one more npm dependency, held by the lockfile like the rest.
- The request frame — watchdog, trace, one log line, the protocol header — is
  still ours, because it is this server's observability, not routing.


The HTTP authorization amendment in [ADR 0031](0031-madarch-wiki-first-roles-and-identity.md#amendment-http-sign-in)
adds a boundary around both Hono apps. Each request either ends at an exact
method-and-path entry in the sign-in and technical route table, or passes the
session check before entering the authenticated apps. The Hono registrations,
including operation registry routes and wiki fallbacks, run inside that
boundary.
