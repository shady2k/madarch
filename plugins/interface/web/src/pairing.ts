import { browserGrant } from "./oauth-session.ts";
import type { Operations } from "@madarch/contract-operations";
import type { pairingStore } from "./pairing-store.ts";
type Pairing = NonNullable<ReturnType<typeof pairingStore>>;
const json = (data: unknown, status: number) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
type Body = Readonly<Record<string, unknown>>;
async function readBody(request: Request): Promise<Body> {
  const body: unknown = await request.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Body) : {};
}
const field = (body: Body, name: string) => {
  const value = body[name];
  return typeof value === "string" && value.length <= 256 ? value.trim() : "";
};
const ADMIN_PATHS = new Set(["approve", "reject", "revoke", "hint"].map((name) => `/api/pairing/${name}`));
const LIST_PATHS = new Set(["/api/pairing/clients", "/api/pairing/tokens"]);
async function pairRequest(
  request: Request,
  path: string,
  store: Pairing,
  operator: string | undefined,
  types: readonly string[],
) {
  if (LIST_PATHS.has(path)) return listPairing(request, store, operator);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (request.headers.get("content-type") !== "application/json") return json({ error: "Expected JSON" }, 415);
  if (ADMIN_PATHS.has(path)) return decidePairing(request, path, store, operator, types);
  if (request.headers.has("origin") || request.headers.has("authorization"))
    return json({ error: "Expected uncredentialed client" }, 403);
  return clientPairing(request, path, store);
}
async function listPairing(request: Request, store: Pairing, operator: string | undefined) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (!operator) return json({ error: "Owner session required" }, 403);
  return json(await store.list(), 200);
}
async function approveDecision(store: Pairing, operator: string, types: readonly string[], body: Body) {
  if (!types.length) return json({ error: "No available entity types" }, 409);
  const name = field(body, "name");
  if (!name) return json({ error: "Client name required" }, 400);
  return (await store.approve(field(body, "code"), operator, types, name))
    ? json({}, 200)
    : json({ error: "Invalid code" }, 404);
}
async function rejectDecision(store: Pairing, operator: string, body: Body) {
  return (await store.reject(field(body, "code"), operator)) ? json({}, 200) : json({ error: "Invalid code" }, 404);
}
async function revokeDecision(store: Pairing, body: Body) {
  return (await store.revoke(field(body, "actorId") || field(body, "id")))
    ? json({}, 200)
    : json({ error: "Agent not found" }, 404);
}
async function decidePairing(
  request: Request,
  path: string,
  store: Pairing,
  operator: string | undefined,
  types: readonly string[],
) {
  if (!operator) return json({ error: "Owner session required" }, 403);
  const body = await readBody(request);
  if (path === "/api/pairing/approve") return approveDecision(store, operator, types, body);
  if (path === "/api/pairing/reject") return rejectDecision(store, operator, body);
  if (path === "/api/pairing/hint") return json({ name: await store.hint(field(body, "code")) }, 200);
  return revokeDecision(store, body);
}
async function clientPairing(request: Request, path: string, store: Pairing) {
  if (path === "/api/pairing/requests" || path === "/api/pairing/mcp/requests") {
    const body = await readBody(request);
    const started = await store.start(
      path === "/api/pairing/mcp/requests" ? "mcp" : "cli",
      field(body, "previousToken"),
      field(body, "name"),
    );
    return json(started, 201);
  }
  if (path !== "/api/pairing/claim") return json({ error: "Not found" }, 404);
  const body = await readBody(request);
  const claimed = await store.claim(field(body, "claim"));
  return claimed ? json(claimed, 200) : json({ error: "Pairing not approved or expired" }, 409);
}
async function sessionOperations(ops: Operations, request: Request, session: RouteOptions["session"]) {
  if (!session) return undefined;
  const verified = await browserGrant(request, session.auth);
  const scope = session.scope?.();
  if (!verified || !scope || (verified.workspaceId && verified.workspaceId !== scope.workspaceId)) return undefined;
  const { grantId, expiresAt } = verified;
  return ops.forWeb?.({
    ...scope,
    principalId: scope.ownerId,
    grantId,
    actions: ["read", "create", "update", "delete"],
    types: ["*"],
    live: () => {
      const current = session.scope?.();
      return (
        !request.signal.aborted &&
        Date.parse(expiresAt) > Date.now() &&
        current?.ownerId === scope.ownerId &&
        current.workspaceId === scope.workspaceId &&
        current.revision === scope.revision
      );
    },
  });
}
async function clientOperations(
  request: Request,
  ops: Operations,
  pairing: Pairing | undefined,
  session: RouteOptions["session"],
) {
  const auth = request.headers.get("authorization");
  const browser = await sessionOperations(ops, request, session);
  if (browser) return browser;
  if (!pairing || request.headers.has("origin")) return undefined;
  const token = bearer(auth);
  if (!token) return undefined;
  const grant = await pairing.authenticate(token);
  return scopeOperations(ops, grant);
}
type RouteOptions = {
  origin: string;
  pairing: Pairing | undefined;
  session?: {
    auth: Parameters<typeof browserGrant>[1];
    scope?: (() => { workspaceId: string; revision: string; ownerId: string } | undefined) | undefined;
  };
  ops: Operations;
  invoke: (request: Request, url: URL, ops: Operations) => Promise<Response>;
};
export async function clientRoute(request: Request, url: URL, { origin, pairing, ops, invoke, session }: RouteOptions) {
  const path = url.pathname;
  if (path.startsWith("/api/pairing/")) {
    return routePairing(request, path, { origin, pairing, ops, invoke, ...(session && { session }) });
  }
  if (!operationPath(path)) return undefined;
  const selected = await clientOperations(request, ops, pairing, session);
  if (!selected) return json({ error: "Authorization required" }, 401);
  if (!isInvocation(request, path)) return selected;
  if (request.headers.has("cookie") && request.headers.get("origin") !== origin)
    return json({ error: "Unexpected origin" }, 403);
  return invoke(request, url, selected);
}

async function routePairing(request: Request, path: string, options: RouteOptions) {
  const { pairing, session, origin, ops } = options;
  if (!pairing) return json({ error: "Pairing unavailable" }, 404);
  const originOk = request.headers.get("origin") === origin;
  const operator =
    session && (LIST_PATHS.has(path) || originOk) ? await browserGrant(request, session.auth) : undefined;
  return pairRequest(request, path, pairing, operator?.principalId, operator ? pairingTypes(ops) : []);
}
function pairingTypes(ops: Operations) {
  return [
    ...new Set(
      (ops.describeAll?.() ?? []).flatMap(({ name, entityKind }) => {
        const prefix = name.split(".")[0];
        return entityKind && prefix ? [prefix] : [];
      }),
    ),
  ];
}
const operationPath = (path: string) => path.startsWith("/api/operations") || path === "/api/ui/events";
const isInvocation = (request: Request, path: string) => path === "/api/operations/invoke" && request.method === "POST";
const bearer = (raw: string | null) => /^Bearer ([^\s]+)$/.exec(raw ?? "")?.[1];

const scopeOperations = (ops: Operations, grant: Awaited<ReturnType<Pairing["authenticate"]>>) =>
  grant &&
  ops.forClient?.({
    principalId: grant.ownerId,
    via: grant.adapter,
    grantId: grant.agentId,
    issuedBy: grant.principalId,
    workspaceId: grant.workspaceId,
    revision: grant.revision,
    actions: grant.actions,
    types: grant.types,
    live: grant.live,
  });
