import type { Auth, AuthGrant } from "@madarch/contract-auth";
import { auditUnauthorized, type AuthAudit } from "./auth-audit.ts";
import type { Operations } from "@madarch/contract-operations";

type AuthLike = Pick<Auth, "authenticate">;
type McpService = Readonly<{
  readonly http: Readonly<{ handle(request: Request, scopedOps: Operations): Promise<Response> }>;
}>;
type McpServices = Readonly<{
  readonly auth: () => AuthLike | undefined;
  readonly mcp: () => McpService | undefined;
}>;
type Scope = Readonly<{ workspaceId: string; revision: string; ownerId?: string }>;
export type McpRoute = Readonly<{
  readonly ops: Operations;
  readonly services: McpServices;
  readonly scope?: () => Scope | undefined;
  readonly resource: string;
  readonly metadataUrl: string;
  readonly audit?: AuthAudit;
}>;
const json = (message: string, status: number, extra: Record<string, string> = {}) =>
  Response.json({ error: message }, { status, headers: { "cache-control": "no-store", ...extra } });
const unauthorized = (metadataUrl: string) =>
  json("Authorization required", 401, {
    "www-authenticate": `Bearer resource_metadata="${metadataUrl}"`,
  });
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const bearer = (request: Request): string | undefined => {
  const raw = request.headers.get("authorization");
  return raw ? (/^Bearer[ \t]+([^\s]+)$/i.exec(raw.trim())?.[1] ?? undefined) : undefined;
};
const validGrant = (grant: AuthGrant | undefined): grant is AuthGrant & { readonly workspaceId: string } => {
  if (!grant) return false;
  const fields = [grant.grantId, grant.principalId, grant.workspaceId];
  const lists = [grant.actions, grant.types];
  const validLists = lists.every((list) => Array.isArray(list) && list.length > 0 && list.every(text));
  const expiry = Date.parse(grant.expiresAt);
  return fields.every(text) && validLists && Number.isFinite(expiry) && expiry > Date.now();
};
async function verifiedGrant(
  request: Request,
  auth: AuthLike | undefined,
): Promise<(AuthGrant & { readonly workspaceId: string }) | undefined> {
  const credential = bearer(request);
  if (!auth || !credential) return undefined;
  try {
    const grant = await auth.authenticate(credential, "client", request.signal);
    return validGrant(grant) ? grant : undefined;
  } catch {
    return undefined;
  }
}
const resourceAllowed = (g: AuthGrant, r: string) => g.resource === undefined || g.resource === r;
const validScope = (scope: Scope | undefined): scope is Scope =>
  Boolean(scope && text(scope.workspaceId) && text(scope.revision));
type McpTarget = Readonly<{ mcp: McpService; scope: Scope }>;
function mcpTarget(route: McpRoute): McpTarget | undefined {
  const mcp = route.services.mcp();
  const scope = route.scope?.();
  return mcp && validScope(scope) ? { mcp, scope } : undefined;
}
const clientGrant = (grant: AuthGrant & { readonly workspaceId: string }, scope: Scope, signal: AbortSignal) => {
  const expiry = Date.parse(grant.expiresAt);
  return {
    grantId: text(grant.agentId) ? grant.agentId : grant.grantId,
    via: "mcp",
    principalId: text(scope.ownerId) ? scope.ownerId : grant.principalId,
    issuedBy: grant.principalId,
    workspaceId: grant.workspaceId,
    revision: scope.revision,
    actions: grant.actions,
    types: grant.types,
    ...(grant.name ? { name: grant.name } : {}),
    live: () => !signal.aborted && expiry > Date.now(),
  };
};
async function postMcp(request: Request, route: McpRoute, remoteAddress?: string): Promise<Response> {
  const auth = route.services.auth();
  if (!auth) return unauthorized(route.metadataUrl);
  const grant = await verifiedGrant(request, auth);
  if (!grant) {
    await auditUnauthorized(request, bearer(request), route.audit, remoteAddress);
    return unauthorized(route.metadataUrl);
  }
  if (!resourceAllowed(grant, route.resource)) return unauthorized(route.metadataUrl);
  const target = mcpTarget(route);
  if (!target) return json("Not found", 404);
  const scoped = route.ops.forClient?.(clientGrant(grant, target.scope, request.signal));
  if (!scoped) return json("Not found", 404);
  try {
    return await target.mcp.http.handle(request, scoped);
  } catch {
    return json("MCP request failed", 500);
  }
}
export async function handleMcpRequest(
  request: Request,
  url: URL,
  route: McpRoute | undefined,
  remoteAddress?: string,
): Promise<Response | undefined> {
  if (url.pathname !== "/mcp") return undefined;
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  if (!route) return json("Not found", 404);
  return postMcp(request, route, remoteAddress);
}
