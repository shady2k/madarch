import { z } from "zod";
import { jsonObject, type JsonObject, type JsonValue } from "@madarch/contract-ui";
import { pairingResolved } from "@madarch/contract-auth";
import { auditUnauthorized, type AuthAudit } from "./auth-audit.ts";
import type { PlatformEvents } from "@madarch/contract-queue";
import { browserGrant } from "./oauth-session.ts";
import { entityTypeMap, type Operations } from "@madarch/contract-operations";
import type { pairingStore } from "./pairing-store.ts";
type Pairing = NonNullable<ReturnType<typeof pairingStore>>;
const json = (data: JsonValue, status: number) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
type Body = JsonObject;
async function readBody(request: Request): Promise<Body> {
  try {
    return jsonObject(z.json().parse(await request.json())) ?? {};
  } catch {
    return {};
  }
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
  events?: PlatformEvents,
) {
  if (LIST_PATHS.has(path)) return listPairing(request, store, operator);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (request.headers.get("content-type") !== "application/json") return json({ error: "Expected JSON" }, 415);
  if (ADMIN_PATHS.has(path)) return decidePairing(request, path, store, operator, types);
  if (request.headers.has("origin") || request.headers.has("authorization"))
    return json({ error: "Expected uncredentialed client" }, 403);
  return clientPairing(request, path, store, types, events);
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
  if (path === "/api/pairing/hint") {
    const name = await store.hint(field(body, "code"));
    return json({ name: name ?? "", pending: name !== undefined }, 200);
  }
  return revokeDecision(store, body);
}
async function clientPairing(
  request: Request,
  path: string,
  store: Pairing,
  types: readonly string[],
  events?: PlatformEvents,
) {
  if (path === "/api/pairing/requests" || path === "/api/pairing/mcp/requests") {
    const body = await readBody(request);
    const started = await store.start(
      path === "/api/pairing/mcp/requests" ? "mcp" : "cli",
      field(body, "previousToken"),
      field(body, "name"),
      types,
    );
    return json(started, 201);
  }
  if (path === "/api/pairing/wait") return waitForPairing(request, store, events);
  if (path !== "/api/pairing/claim") return json({ error: "Not found" }, 404);
  const body = await readBody(request);
  const claimed = await store.claim(field(body, "claim"));
  return claimed ? json(claimed, 200) : json({ error: "Pairing not approved or expired" }, 409);
}
async function waitForPairing(request: Request, store: Pairing, events?: PlatformEvents) {
  if (!events) return json({ error: "Pairing events unavailable" }, 503);
  const claim = field(await readBody(request), "claim");
  const current = await store.decision(claim);
  if (!current) return json({ error: "Pairing unavailable" }, 404);
  return pairingStream(request, store, events, claim);
}
function pairingStream(request: Request, store: Pairing, events: PlatformEvents, claim: string) {
  let dispose = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      dispose = startPairingStream(controller, request, store, events, claim);
    },
    cancel() {
      dispose();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}
function startPairingStream(
  controller: ReadableStreamDefaultController<Uint8Array>,
  request: Request,
  store: Pairing,
  events: PlatformEvents,
  claim: string,
) {
  let closed = false;
  const subscription: { off?: (() => void) | undefined } = {};
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    subscription.off?.();
    request.signal.removeEventListener("abort", abort);
  };
  const finish = (decision?: string) => {
    if (closed) return;
    cleanup();
    if (decision) controller.enqueue(new TextEncoder().encode(`data: ${decision}\n\n`));
    controller.close();
  };
  const abort = () => {
    finish();
  };
  const timer = setTimeout(() => {
    finish("expired");
  }, 300_000).unref();
  request.signal.addEventListener("abort", abort, { once: true });
  const check = async () => {
    const decision = await store.decision(claim);
    if (decision !== "pending") finish(decision ?? "expired");
  };
  subscription.off = subscribePairing(request.signal, events, store.workspaceId, check, abort);
  return cleanup;
}
function subscribePairing(
  signal: AbortSignal,
  events: PlatformEvents,
  workspaceId: string,
  check: () => Promise<void>,
  abort: () => void,
) {
  try {
    signal.throwIfAborted();
    const off = events.subscribe({ id: crypto.randomUUID(), workspaceId, topic: pairingResolved.id }, check);
    void check().catch(abort);
    return off;
  } catch {
    abort();
    return undefined;
  }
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
  const browser = await sessionOperations(ops, request, session);
  return browser ?? scopeOperations(ops, await clientGrant(request, pairing));
}

export async function clientGrant(request: Request, pairing: Pairing | undefined) {
  if (!pairing || request.headers.has("origin")) return undefined;
  const token = bearer(request.headers.get("authorization"));
  if (!token) return undefined;
  const grant = await pairing.authenticate(token);
  return grant?.live() ? grant : undefined;
}
type RouteOptions = {
  origin: string;
  pairing: Pairing | undefined;
  events?: PlatformEvents;
  session?: {
    auth: Parameters<typeof browserGrant>[1];
    scope?: (() => { workspaceId: string; revision: string; ownerId: string } | undefined) | undefined;
  };
  ops: Operations;
  audit?: AuthAudit;
  remoteAddress?: string;
  invoke: (request: Request, url: URL, ops: Operations) => Promise<Response>;
};
export async function clientRoute(request: Request, url: URL, options: RouteOptions) {
  const { origin, pairing, ops, invoke, session } = options;
  const path = url.pathname;
  if (path.startsWith("/api/pairing/")) {
    return routePairing(request, path, options);
  }
  if (!operationPath(path)) return undefined;
  const selected = await clientOperations(request, ops, pairing, session);
  if (!selected) {
    await auditUnauthorized(
      request,
      bearer(request.headers.get("authorization")) ?? undefined,
      options.audit,
      options.remoteAddress,
    );
    return json({ error: "Authorization required" }, 401);
  }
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
  return pairRequest(request, path, pairing, operator?.principalId, pairingTypes(ops), options.events);
}
function pairingTypes(ops: Operations) {
  return entityTypeMap(ops.describeAll?.() ?? []).known;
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
    ...(grant.name ? { name: grant.name } : {}),
    live: grant.live,
  });
