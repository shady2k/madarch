import { browserGrant } from "./oauth-session.ts";
import type { Operations } from "@madarch/contract-operations";
import type { pairingStore } from "./pairing-store.ts";
type Pairing = NonNullable<ReturnType<typeof pairingStore>>;
const json = (data: unknown, status: number) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
async function field(request: Request, name: string) {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || !Object.hasOwn(body, name)) return "";
  const value: unknown = Reflect.get(body, name);
  return typeof value === "string" && value.length <= 256 ? value : "";
}
async function pairRequest(
  request: Request,
  path: string,
  store: Pairing,
  operator: string | undefined,
  types: readonly string[],
) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (request.headers.get("content-type") !== "application/json") return json({ error: "Expected JSON" }, 415);
  if (path === "/api/pairing/approve" || path === "/api/pairing/revoke")
    return decidePairing(request, path, store, operator, types);
  if (request.headers.has("origin") || request.headers.has("authorization"))
    return json({ error: "Expected uncredentialed client" }, 403);
  return clientPairing(request, path, store);
}
async function decidePairing(
  request: Request,
  path: string,
  store: Pairing,
  operator: string | undefined,
  types: readonly string[],
) {
  if (!operator) return json({ error: "Owner session required" }, 403);
  if (path === "/api/pairing/approve") {
    if (!types.length) return json({ error: "No available entity types" }, 409);
    return (await store.approve(await field(request, "code"), operator, types))
      ? json({}, 200)
      : json({ error: "Invalid code" }, 404);
  }
  return (await store.revoke(await field(request, "actorId")))
    ? json({}, 200)
    : json({ error: "Agent not found" }, 404);
}
async function clientPairing(request: Request, path: string, store: Pairing) {
  if (path === "/api/pairing/requests" || path === "/api/pairing/mcp/requests") {
    const started = await store.start(
      path === "/api/pairing/mcp/requests" ? "mcp" : "cli",
      await field(request, "previousToken"),
    );
    return json(started, 201);
  }
  if (path !== "/api/pairing/claim") return json({ error: "Not found" }, 404);
  const claimed = await store.claim(await field(request, "claim"));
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
  approval: string | undefined,
  session: RouteOptions["session"],
) {
  const auth = request.headers.get("authorization");
  const browser = await sessionOperations(ops, request, session);
  if (browser) return browser;
  if (!approval) return undefined;
  if (!pairing || request.headers.has("origin")) return undefined;
  const token = bearer(auth);
  if (!token) return undefined;
  const grant = await pairing.authenticate(token);
  return scopeOperations(ops, grant);
}
type RouteOptions = {
  origin: string;
  pairing: Pairing | undefined;
  approval: string | undefined;
  session?: {
    auth: Parameters<typeof browserGrant>[1];
    scope?: (() => { workspaceId: string; revision: string; ownerId: string } | undefined) | undefined;
  };
  ops: Operations;
  invoke: (request: Request, url: URL, ops: Operations) => Promise<Response>;
};
export async function clientRoute(
  request: Request,
  url: URL,
  { origin, pairing, approval, ops, invoke, session }: RouteOptions,
) {
  const path = url.pathname;
  if (path.startsWith("/api/pairing/")) {
    return routePairing(request, path, { origin, pairing, approval, ops, invoke, ...(session && { session }) });
  }
  if (!operationPath(path)) return undefined;
  const selected = await clientOperations(request, ops, pairing, approval, session);
  if (!selected) return json({ error: "Authorization required" }, 401);
  if (!isInvocation(request, path)) return selected;
  if (request.headers.has("cookie") && request.headers.get("origin") !== origin)
    return json({ error: "Unexpected origin" }, 403);
  return invoke(request, url, selected);
}

async function routePairing(request: Request, path: string, options: RouteOptions) {
  const { pairing, approval, session, origin, ops } = options;
  if (!pairing || !approval) return json({ error: "Pairing unavailable" }, 404);
  const operator =
    session && request.headers.get("origin") === origin ? await browserGrant(request, session.auth) : undefined;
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
