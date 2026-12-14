# 0031. madarch's own wiki opens first; one page serves every role and level; identity is git locally and OIDC on a server

Status: accepted
Date: 2026-10-23

Amends 0029: its reader levels gain layers, glossaries and roles inside one page, and its remote
(the server) gains an identity. Builds on 0021 (the product repository contract) and 0023 (people's
writing is in git).

## Context and problem

A fresh install opens an empty wiki. The wiki must also serve a product manager who has never heard
the word "manifest" and an experienced product engineer, and it must say who wrote an edit, an
answer or a correction. The owner's words, 2026-10-23:

- On the first page: «Здесь должна быть ссылка на документацию madarch. Мы же с тобой
  договаривались, что у нас будет вики самого madarch. И вот если пользователь только запустил, у
  него еще ничего нет, и чтобы не показывать пустую страницу открывать по умолчанию вики самого
  madarch?»
- On the help link: «Ссылка на документацию madarch на каждой странице пожалуй делать не нужно, Давай
  вынесем в header рядом с глобусом иконку с вопросом.»
- On readers: «Эта вики должна содержать сведения для разных ролей и уровня знаний, как для
  какого-нибудь продакта, который вообще не слышал слово "манифест", так и для опытного продуктового
  инженера.» And, agreeing: «отдельная версия страницы - это плохая практика».
- On glossaries: «Ну да, ведь у нас же еще должен быть глоссарий! И не только наш madarch, но и
  глосарий каждого продукта.»
- On roles: «роль нужно будет брать из профиля пользователя».
- On local identity he answered «Да» to the reasoning that a local login protects nothing, because
  the person can commit to git directly, and that it breaks "download and run".

## Decision

**madarch's own wiki.** madarch's documentation is a product like any other: the madarch product
repository, built by the same engine and format, with every statement grounded. With no product yet,
the root opens madarch's wiki instead of an empty page. madarch is always in the product selector.
A «?» icon in the top bar, beside the language globe, opens madarch's documentation from any
product. Pages carry no documentation link of their own.

**One page, in layers; no page versions.** Readers of every level get the same page, ordered from
general to particular, with a plain "in two words" summary first. Every term is a link to the
glossary.

**Glossaries.** Each product has a glossary kind: the terms the agent finds in the product's
documents and code, each grounded, with a plain-language definition, synonyms and the code names it
maps to. An ambiguous term becomes an open question. madarch's own glossary (manifest, kind,
template, ground, statement, fill and the rest) lives in madarch's wiki.

**Roles.** A role (product, analyst, architect, developer, operations, tester, or "everything")
chooses which template blocks are open and what leads the navigation. The manifest declares the
blocks per role.
- Locally, the role is asked once on the first open, can be skipped (default: everything), is kept in
  the user's settings on the machine and can be switched in the top bar.
- With a team server, the default role comes from the user's SSO groups, and the profile can
  override it. For Keycloak this is the groups claim in the token.
- The role is never guessed from behaviour.

**Identity.** One "who is the user" seam, with two implementations now.
- Local: no sign-in. The author is git's `user.name` and `user.email`. Commits are signed with the
  user's own git signing key when one is configured. Every write is marked "local, not verified",
  because git's author is whatever the person set.
- Server: the person signs in from the local madarch with OpenID Connect, the way `gh auth login` and
  `az login` do: the device authorization grant (RFC 8628) or a browser flow. Keycloak or any OIDC
  provider works; GitHub or GitLab suit small teams. The server accepts changes only from a verified
  identity, sets the author from the verified claims, commits as itself (the committer) and signs the
  commit. This is git's author/committer split, as GitHub does for edits made in its web editor.
- A product setting can require a verified identity to open its wiki.
- Every edit, answer and correction records its author and how the author was verified.

## Consequences

- The root of a clean products home opens madarch's wiki, and the «?» icon reaches it from every
  product.
- Manifests gain per-role block lists and a glossary kind. The training repository's glossary page
  lists its terms with grounds, and flags "payment token" as ambiguous.
- Local writes work offline and need no account. An answer written in the wiki is committed with the
  git identity and marked "local, not verified".
- The server half (OIDC sign-in, server commits, the require-verified setting, SSO groups for roles)
  is designed here and left for the server milestone. The identity seam is the one place it plugs in.

## Open

- The exact wording and storage of the "how verified" mark on a written file.
- Which OIDC flow the local madarch tries first, device or browser.
- How the manifest names the per-role blocks.


## Amendment (HTTP sign-in)

The local installation administrator sets the owner’s display name with
`madarch owner-name "Fixture Owner" --home <products-home>`. During initial
setup, run it after the first `madarch start` prepares the authorization
database. It also works for an existing installation with products and
credentials. It stores the name on the local owner in `auth_principals` in the
installation authorization database. Names are trimmed, single-line text of
1 to 120 characters. Before setup, authored HTTP writes use the fixed label
`Installation owner`. After the display name, the administrator can supply
its Russian genitive form as a second argument. Russian delegated attribution
uses that form when present, and uses the display name otherwise.

Authored HTTP operations use the owner identified by the authenticated
session or Bearer credential. The setup command projects a rename to the
retained person vertices in the existing published product graphs. It keeps
the same person ID, so the history and pages that resolve that ID show the
new name. Local Git settings cannot replace that label. Browser sessions,
personal access tokens and delegated tokens retain their principal IDs.

The HTTP entry requires authentication before it selects a product, redirects,
serves wiki pages, or dispatches operations. The pre-login surface serves the
sign-in page and its listed static files, the one-time code exchange, and
data-less liveness and daemon proof. The API uses the standard JSON refusal for
missing or invalid credentials.

`madarch connect` starts a client pairing with `POST /api/pairing/requests`
and polls `POST /api/pairing/claim`. These exact routes extend the pre-login
surface. A request expires after ten minutes. The server stores the SHA-256
hash of the 256-bit wait token and the hash of the peer IP. It allows at
most five requests per source in ten minutes and 100 pending requests across
the installation.

In the wiki's Access settings, a signed-in person may reject the request or
approve it under the existing Origin and CSRF checks. They choose the client
label, product, actions, kinds and token expiry. A rejected or expired
request issues no credential. A successful claim creates an ordinary
delegated token and marks the request retrieved in one transaction. Only
the first successful claim returns the secret. Manual token creation and
revocation continue through the wiki and `madarch access`. A saved CLI
profile can hold a personal or delegated credential. Pairing records the
active server origin in `cli-profiles/active.json` in both output modes. The
file contains the origin alone and is written atomically with mode `0600`.

The local operator runs `madarch start` or `madarch login` to get a link with
a five-minute code in the URL fragment. The reader confirms the code on the
page. A single PostgreSQL transaction spends the code and creates the session.
The browser holds a persistent HttpOnly, SameSite=Lax session cookie. The
session renews during continued use. Cookie-authenticated writes require a
matching Origin and the session's CSRF token. HTTPS sessions use Secure
cookies. HTTP remains available on loopback and the LAN. A network HTTP
listener prints a startup warning.

For a TLS-terminating reverse proxy on the same machine, start the daemon on
loopback with `MADARCH_PUBLIC_URL=https://wiki.example.org madarch start`.
The proxy preserves the external Host and replaces `X-Forwarded-Proto` with
`https` on HTTPS requests. The daemon accepts that scheme only from a loopback
connection to the configured host. `madarch start` and `madarch login` print
links for the saved external origin. Restart the daemon to change or remove
this setting.

CLI data commands require explicit authentication. To sign the CLI in, print a
fresh link with `madarch login --no-open` and paste it into `madarch auth login`.
For a server addressed by URL, give `madarch auth login --api-url <url>` that
server's address. The confirmation POST exchanges the one-time code for a
30-day Bearer credential and saves a profile scoped to the server origin
with mode 0600. An exchange consumes the code once across browser and CLI.
The server checks expiration and revocation on each request.

The CLI chooses `MADARCH_TOKEN`, then `--token-file`, then the saved profile.
The selected source alone determines whether the command can proceed.
`madarch auth status` verifies the selected credential and reports its source
without showing the secret. `madarch auth logout` deletes the local profile
for that origin. Fill agents continue to use their scoped run tokens.

The installation authorization database holds irreversible hashes of login
codes, browser credentials and CLI access credentials. It lives separately from each product's graph.
Installation database preparation creates a single local person with a stable
UUID. Login codes, browser sessions and CLI credentials refer to that principal. People and service
accounts share the principal table. An OIDC issuer and subject can be bound
later and the pair is unique when both values are present.

### Git and graph writes

The wiki's Problems dismissal commits a file with the signed-in person as
Git Author and `madarch` as Git Committer. Graph entity creation, editing,
deletion and import, work mutations, and graph decisions only update the
graph. They keep their author and confirmation method in graph history.

When authorizing a Git-writing operation for a delegated client, use the
person who issued the token as Git Author and the client's recorded label
as Git Committer. The commit carries no duplicate `Co-authored-by` trailer.
The public delegated operations currently write only to the graph. See
[0046](0046-operation-registry.md) for the published operation contract.

## Amendment (the sign-in screen and local one-click sign-in, 2026-12-14)

The owner, 2026-12-14: «А почему так? UI нельзя было сделать?» — a browser that opens the wiki
without a session saw the raw JSON refusal on a black screen. The refusal is still the rule for
data, and the browser now sees the sign-in screen.

A `GET` that carries no `Authorization`, accepts `text/html`, and names no data or asset surface
(the first segment of its path, or the first segment after `/products/<product>/`, is not `api`,
`graphql` or `assets`; a page whose deeper path holds such a segment is still a page) is a browser
navigation. Without a valid
session the answer is `401` with the bytes of `login.html` (the page `GET /login` serves),
`content-type: text/html; charset=utf-8`, `cache-control: no-store`,
`referrer-policy: no-referrer`, `vary: Accept`, and no `Location`. Every page path — an existing
product, an unknown one, a nested one — gets the same answer, so the refusal never says whether a
product or a route exists. A tree whose `login.html` was not built keeps the strict JSON refusal;
the response does not report the build. Everything else — any request with `Authorization`
(including a rejected Bearer or a fill credential), any `/api/*`, `/graphql`, `/assets/*`,
non-`GET` methods, and any request that does not accept `text/html` — keeps the strict JSON `401`
with `INVALID_TOKEN` and no redirect. Pre-login routes, cookies, CSRF and forwarding are unchanged.

Until the shared server brings its external provider (OIDC), every installation is in the local
mode, named by one predicate `localSignInEnabled()` (`src/local-sign-in.ts`): local identity is the
machine's own (above), so a person opening the wiki on the machine signs in with one press of
«Войти» instead of pasting the link `madarch login` prints. The pre-login route
`POST /api/auth/local` takes an empty `application/json` object strictly, requires this site's
`Origin` (no header or a foreign one is `403`), and creates the same persistent browser session of
the local owner that the code exchange creates — one transaction through the same authorization
seam, the same `HttpOnly`, `SameSite=Lax` session cookie and CSRF cookie, `Secure` only over HTTPS.
It admits no Bearer credential and writes nothing else. The sign-in screen returns the person to
the page that asked for a session (a local path only; `/` otherwise, and `/login` itself goes to
`/`).

The one-time code exchange `POST /api/login` stays for the CLI and as the reserve way in: a link
printed by `madarch start` or `madarch login` with a code in the URL fragment still opens the
sign-in screen in its confirmation form (`signIn.confirm`), and `madarch auth login` still
exchanges its code for a 30-day Bearer credential. The CLI, the API, fill agents and Bearer
requests are served exactly as before.
