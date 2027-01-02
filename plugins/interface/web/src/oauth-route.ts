import type { JsonValue } from "@madarch/contract-ui";
import type { Auth } from "@madarch/contract-auth";
import { handleMcpRequest, type McpRoute } from "./mcp-route.ts";
import { authorizeRequest } from "./oauth-authorize.ts";
import {
  field,
  json,
  authorizationMetadata,
  oauthError,
  protectedMetadata,
  rawField,
  readFields,
  text,
  type Fields,
  type OAuthRoute,
} from "./oauth-params.ts";
import { tokenRequest } from "./oauth-token.ts";

export type { OAuthRoute } from "./oauth-params.ts";

const PROTECTED_PATH = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_PATH = "/.well-known/oauth-authorization-server";
const AUTHORIZE_PATH = "/oauth/authorize";
const REGISTER_PATH = "/oauth/register";
const TOKEN_PATH = "/oauth/token";
const REVOKE_PATH = "/oauth/revoke";
const KNOWN_PATHS = new Set([
  PROTECTED_PATH,
  AUTHORIZATION_PATH,
  AUTHORIZE_PATH,
  REGISTER_PATH,
  TOKEN_PATH,
  REVOKE_PATH,
]);
const GRANTS = new Set(["authorization_code", "refresh_token"]);
const RESPONSE_CODE: string = "code";

function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { allow, "cache-control": "no-store" } });
}

function metadataResponse(request: Request, data: JsonValue): Response {
  if (request.method !== "GET") return methodNotAllowed("GET");
  return json(data);
}

function wellKnownResponse(request: Request, path: string, route: OAuthRoute): Response | undefined {
  if (path === PROTECTED_PATH) return metadataResponse(request, protectedMetadata(route));
  if (path === AUTHORIZATION_PATH) return metadataResponse(request, authorizationMetadata(route));
  return undefined;
}

function isOAuthPath(path: string): boolean {
  return path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-");
}

function hasSpaceOrControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    const code = value.charCodeAt(index);
    if (/\s/.test(char) || code < 32 || code === 127) return true;
  }
  return false;
}

function stringList(value: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const items = value.filter(
    (item): item is string => typeof item === "string" && item.length > 0 && !hasSpaceOrControl(item),
  );
  return items.length === value.length ? [...new Set(items)] : undefined;
}

function allowedList(fields: Fields, name: string, allowed: (value: string) => boolean): boolean {
  const raw = rawField(fields, name);
  if (raw === undefined) return true;
  const values = stringList(raw);
  return Boolean(values && values.every(allowed));
}

function registration(fields: Fields): { name: string; redirectUris: string[] } | undefined {
  const name = field(fields, "client_name", "name");
  if (!text(name)) return undefined;
  const redirectUris = stringList(rawField(fields, "redirect_uris", "redirectUris"));
  if (!redirectUris) return undefined;
  const method = field(fields, "token_endpoint_auth_method", "tokenEndpointAuthMethod");
  if (method !== undefined && method !== "none") return undefined;
  if (!allowedList(fields, "grant_types", (value) => GRANTS.has(value))) return undefined;
  if (!allowedList(fields, "response_types", (value) => value === RESPONSE_CODE)) return undefined;
  return { name: name.trim(), redirectUris };
}

async function registerClient(request: Request, auth: Auth): Promise<Response> {
  const fields = await readFields(request);
  const input = fields ? registration(fields) : undefined;
  if (!input) return oauthError("invalid_client_metadata", 400);
  let client;
  try {
    client = await auth.registerOAuthClient(input, request.signal);
  } catch {
    return oauthError("invalid_client_metadata", 400);
  }
  return json(
    {
      client_id: client.id,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: [RESPONSE_CODE],
    },
    201,
  );
}

async function revokeRequest(request: Request, auth: Auth): Promise<Response> {
  const fields = await readFields(request);
  if (!fields) return oauthError("invalid_request", 400);
  const token = field(fields, "token");
  const clientId = field(fields, "client_id", "clientId");
  if (!text(token) || !text(clientId)) return oauthError("invalid_request", 400);
  try {
    await auth.revokeOAuthToken(token, clientId, request.signal);
  } catch {
    return oauthError("server_error", 500);
  }
  return new Response(null, {
    status: 200,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function oauthAction(
  request: Request,
  url: URL,
  route: OAuthRoute,
  headers: Readonly<Record<string, string>>,
  hasLocalization: () => boolean,
): Promise<Response> {
  if (url.pathname !== AUTHORIZE_PATH && request.method !== "POST") return methodNotAllowed("POST");
  const auth = route.auth();
  if (!auth) return oauthError("temporarily_unavailable", 503);
  if (url.pathname === AUTHORIZE_PATH) return authorizeRequest(request, url, route, auth, headers, hasLocalization);
  if (url.pathname === REGISTER_PATH) return registerClient(request, auth);
  if (url.pathname === TOKEN_PATH) return tokenRequest(request, route, auth);
  return revokeRequest(request, auth);
}

async function handleOAuthRequest(
  request: Request,
  url: URL,
  route: OAuthRoute | undefined,
  headers: Readonly<Record<string, string>>,
  hasLocalization: () => boolean,
): Promise<Response | undefined> {
  const path = url.pathname;
  const known = KNOWN_PATHS.has(path);
  if (!known && !isOAuthPath(path)) return undefined;
  if (!route) return oauthError("invalid_request", 404);
  if (!known) return oauthError("invalid_request", 404);
  const metadata = wellKnownResponse(request, path, route);
  if (metadata) return metadata;
  try {
    return await oauthAction(request, url, route, headers, hasLocalization);
  } catch {
    return oauthError("server_error", 500);
  }
}

export async function routeGateway(
  request: Request,
  url: URL,
  oauthRoute: OAuthRoute | undefined,
  mcpRoute: McpRoute | undefined,
  headers: Readonly<Record<string, string>>,
  hasLocalization: () => boolean,
  remoteAddress?: string,
): Promise<Response | undefined> {
  const oauth = await handleOAuthRequest(request, url, oauthRoute, headers, hasLocalization);
  if (oauth) return oauth;
  return handleMcpRequest(request, url, mcpRoute, remoteAddress);
}
