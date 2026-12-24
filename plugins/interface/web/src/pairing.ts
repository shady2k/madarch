import { browserGrant } from "./oauth-session.ts";
import type { Operations } from "@madarch/contract-operations";
import type { pairingStore } from "./pairing-store.ts";
type Pairing = ReturnType<typeof pairingStore>;
const json = (data: unknown, status: number) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
async function field(request: Request, name: string) {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || !Object.hasOwn(body, name)) return "";
  const value: unknown = Reflect.get(body, name);
  return typeof value === "string" && value.length <= 256 ? value : "";
}
async function pairRequest(request: Request, path: string, store: Pairing, approvedBrowser: boolean) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (request.headers.get("content-type") !== "application/json") return json({ error: "Expected JSON" }, 415);
  if (path === "/api/pairing/approve") {
    if (!approvedBrowser) return json({ error: "Approval requires the operator" }, 403);
    return store.approve(await field(request, "code")) ? json({}, 200) : json({ error: "Invalid code" }, 404);
  }
  if (request.headers.has("origin") || request.headers.has("authorization"))
    return json({ error: "Expected uncredentialed client" }, 403);
  return clientPairing(request, path, store);
}
async function clientPairing(request: Request, path: string, store: Pairing) {
  if (path === "/api/pairing/requests" || path === "/api/pairing/mcp/requests") {
    const started = store.start(path === "/api/pairing/mcp/requests" ? "mcp" : "cli");
    return started ? json(started, 201) : json({ error: "Pairing unavailable" }, 503);
  }
  if (path !== "/api/pairing/claim") return json({ error: "Not found" }, 404);
  const claimed = await store.claim(await field(request, "claim"));
  return claimed ? json(claimed, 200) : json({ error: "Pairing not approved or expired" }, 409);
}
function browserAuthorized(request: Request, approval: string): boolean {
  const auth = request.headers.get("authorization");
  return auth === `Basic ${btoa(`operator:${approval}`)}`;
}

async function sessionOperations(ops: Operations, request: Request, session: RouteOptions["session"]) {
  if (!session) return undefined;
  const verified = await browserGrant(request, session.auth);
  const scope = session.scope?.();
  if (!verified || !scope || (verified.workspaceId && verified.workspaceId !== scope.workspaceId)) return undefined;
  const { principalId, grantId, expiresAt } = verified;
  return ops.forWeb?.({
    ...scope,
    principalId,
    grantId,
    actions: ["read"],
    types: ["*"],
    live: () => !request.signal.aborted && Date.parse(expiresAt) > Date.now(),
  });
}
const asWeb = (ops: Operations) => ops.forWeb?.() ?? ops;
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
  if (!approval) return auth === null ? asWeb(ops) : undefined;
  if (browserAuthorized(request, approval)) return asWeb(ops);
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
    scope?: (() => { workspaceId: string; revision: string } | undefined) | undefined;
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
    if (!pairing || !approval) return json({ error: "Pairing unavailable" }, 404);
    const operator = request.headers.get("origin") === origin && browserAuthorized(request, approval);
    return pairRequest(request, path, pairing, operator);
  }
  if (!operationPath(path)) return undefined;
  const selected = await clientOperations(request, ops, pairing, approval, session);
  if (!selected) return json({ error: "Authorization required" }, 401);
  return isInvocation(request, path) ? invoke(request, url, selected) : selected;
}

const operationPath = (path: string) => path.startsWith("/api/operations") || path === "/api/ui/events";
const isInvocation = (request: Request, path: string) => path === "/api/operations/invoke" && request.method === "POST";

export function operatorLogin(
  request: Request,
  path: string,
  approval: string | undefined,
  headers: Record<string, string>,
) {
  if (path !== "/" || !approval || browserAuthorized(request, approval)) return undefined;
  return new Response("Operator login required", {
    status: 401,
    headers: { ...headers, "www-authenticate": 'Basic realm="madarch"' },
  });
}

const bearer = (raw: string | null) => /^Bearer ([a-f0-9-]{72})$/.exec(raw ?? "")?.[1];

const scopeOperations = (ops: Operations, grant: Awaited<ReturnType<Pairing["authenticate"]>>) =>
  grant &&
  ops.forClient?.({
    principalId: grant.ownerId,
    via: grant.adapter,
    grantId: grant.principalId,
    workspaceId: grant.workspaceId,
    revision: grant.revision,
    actions: ["read", "create", "update", "delete"],
    types: ["*"],
    live: grant.live,
  });
