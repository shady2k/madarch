import type { JsonValue } from "@madarch/contract-ui";
import type { Auth, AuthAction, OAuthTokens } from "@madarch/contract-auth";
import {
  field,
  json,
  oauthError,
  parseActions,
  parseList,
  parseTypes,
  rawField,
  readFields,
  text,
  canonicalTypes,
  legacyTypes,
  typeMap,
  type Fields,
  type OAuthRoute,
  type TypeMap,
} from "./oauth-params.ts";

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value) => right.includes(value));

function scopeOf(tokens: OAuthTokens, known: readonly string[]): string | undefined {
  const defaultActions = tokens.actions.length === 1 && tokens.actions[0] === "read";
  if (defaultActions && sameSet(tokens.types, known)) return undefined;
  return [...tokens.actions, ...tokens.types].join(" ");
}

const tokenResponse = (tokens: OAuthTokens, map: TypeMap): Response => {
  const types = canonicalTypes(tokens.types, map) ?? tokens.types;
  const scope = scopeOf({ ...tokens, types }, map.known);
  return json({
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
    ...(scope !== undefined ? { scope } : {}),
  });
};

async function knownClient(fields: Fields, auth: Auth, signal: AbortSignal): Promise<string | undefined> {
  const clientId = field(fields, "client_id", "clientId");
  if (!text(clientId)) return undefined;
  try {
    const client = await auth.getOAuthClient(clientId, signal);
    return client ? clientId : undefined;
  } catch {
    return undefined;
  }
}

function exchangeInput(
  fields: Fields,
): { code: string; redirectUri: string; verifier: string; resource: string } | undefined {
  const code = field(fields, "code");
  const redirectUri = field(fields, "redirect_uri", "redirectUri");
  const verifier = field(fields, "code_verifier", "codeVerifier");
  const resource = field(fields, "resource");
  if (!text(code)) return undefined;
  if (!text(redirectUri)) return undefined;
  if (!text(verifier)) return undefined;
  if (!text(resource)) return undefined;
  return { code, redirectUri, verifier, resource };
}

async function exchangeCode(
  fields: Fields,
  route: OAuthRoute,
  auth: Auth,
  signal: AbortSignal,
  map: TypeMap,
): Promise<Response> {
  const clientId = await knownClient(fields, auth, signal);
  if (!clientId) return oauthError("invalid_client", 400);
  const input = exchangeInput(fields);
  if (!input) return oauthError("invalid_request", 400);
  if (input.resource !== route.resource) return oauthError("invalid_target", 400);
  let tokens: OAuthTokens | undefined;
  try {
    tokens = await auth.exchangeOAuthCode(
      {
        code: input.code,
        clientId,
        redirectUri: input.redirectUri,
        resource: input.resource,
        codeVerifier: input.verifier,
      },
      signal,
    );
  } catch {
    tokens = undefined;
  }
  return tokens ? tokenResponse(tokens, map) : oauthError("invalid_grant", 400);
}

function parseOptionalField<T>(
  raw: JsonValue | undefined,
  parser: (value: JsonValue | undefined) => T | undefined,
): { readonly ok: true; readonly value?: T } | { readonly ok: false } {
  if (raw === undefined) return { ok: true };
  const value = parser(raw);
  return value === undefined ? { ok: false } : { ok: true, value };
}

const ACTION_TOKENS = new Set(["read", "create", "update", "delete"]);

function scopeTokens(fields: Fields, map: TypeMap): { actions: string[]; types: string[] } | undefined {
  const raw = rawField(fields, "scope");
  if (raw === undefined) return { actions: [], types: [] };
  const tokens = parseList(raw);
  if (!tokens || tokens.length === 0) return undefined;
  const typeTokens = tokens.filter((token) => !ACTION_TOKENS.has(token));
  const rawTypes = typeTokens.length === 0 ? [] : parseTypes(typeTokens);
  const types = rawTypes ? canonicalTypes(rawTypes, map) : undefined;
  if (!types) return undefined;
  return { actions: tokens.filter((token) => ACTION_TOKENS.has(token)), types };
}

function parseScopePart<T>(
  tokens: string[],
  parser: (value: JsonValue | undefined) => T | undefined,
): { readonly ok: true; readonly value?: T } | { readonly ok: false } {
  if (tokens.length === 0) return { ok: true };
  const value = parser(tokens);
  return value === undefined ? { ok: false } : { ok: true, value };
}

function scopeField(fields: Fields, map: TypeMap): { actions?: AuthAction[]; types?: string[] } | undefined {
  const scoped = scopeTokens(fields, map);
  if (!scoped) return undefined;
  const actions = parseScopePart(scoped.actions, parseActions);
  if (!actions.ok) return undefined;
  return {
    ...(actions.value !== undefined ? { actions: actions.value } : {}),
    ...(scoped.types.length > 0 ? { types: scoped.types } : {}),
  };
}

function acceptedTypesField(value: JsonValue | undefined, map: TypeMap): string[] | undefined {
  const list = parseTypes(value);
  return list ? canonicalTypes(list, map) : undefined;
}

function narrowing(fields: Fields, map: TypeMap): { actions?: AuthAction[]; types?: string[] } | undefined {
  const scoped = scopeField(fields, map);
  if (!scoped) return undefined;
  const actions = parseOptionalField(rawField(fields, "actions"), parseActions);
  if (!actions.ok) return undefined;
  const types = parseOptionalField(rawField(fields, "types"), (value) => acceptedTypesField(value, map));
  if (!types.ok) return undefined;
  const narrowed = actions.value ?? scoped.actions;
  const narrowedTypes = types.value ?? scoped.types;
  return {
    ...(narrowed !== undefined ? { actions: narrowed } : {}),
    ...(narrowedTypes !== undefined ? { types: narrowedTypes } : {}),
  };
}

async function rotateToken(
  auth: Auth,
  signal: AbortSignal,
  input: Parameters<Auth["rotateOAuthToken"]>[0],
): Promise<OAuthTokens | undefined> {
  try {
    return await auth.rotateOAuthToken(input, signal);
  } catch {
    return undefined;
  }
}

function refreshParams(
  fields: Fields,
  route: OAuthRoute,
  map: TypeMap,
): Readonly<{ resource: string; token: string; narrow: NonNullable<ReturnType<typeof narrowing>> }> | Response {
  const token = field(fields, "refresh_token", "refreshToken");
  const resource = field(fields, "resource");
  if (!text(token)) return oauthError("invalid_request", 400);
  if (!text(resource)) return oauthError("invalid_request", 400);
  if (resource !== route.resource) return oauthError("invalid_target", 400);
  const narrow = narrowing(fields, map);
  return narrow ? { resource, token, narrow } : oauthError("invalid_request", 400);
}
async function refreshToken(
  fields: Fields,
  route: OAuthRoute,
  auth: Auth,
  signal: AbortSignal,
  map: TypeMap,
): Promise<Response> {
  const clientId = await knownClient(fields, auth, signal);
  if (!clientId) return oauthError("invalid_client", 400);
  const params = refreshParams(fields, route, map);
  if (params instanceof Response) return params;
  const input = { clientId, resource: params.resource, refreshToken: params.token, ...params.narrow };
  let tokens = await rotateToken(auth, signal, input);
  if (!tokens && params.narrow.types) {
    const legacy = legacyTypes(params.narrow.types, map);
    if (legacy) tokens = await rotateToken(auth, signal, { ...input, types: legacy });
  }
  return tokens ? tokenResponse(tokens, map) : oauthError("invalid_grant", 400);
}

export async function tokenRequest(request: Request, route: OAuthRoute, auth: Auth): Promise<Response> {
  const fields = await readFields(request);
  if (!fields) return oauthError("invalid_request", 400);
  const grantType = field(fields, "grant_type", "grantType");
  const map = typeMap(route);
  if (grantType === "authorization_code") return exchangeCode(fields, route, auth, request.signal, map);
  if (grantType === "refresh_token") return refreshToken(fields, route, auth, request.signal, map);
  return oauthError("unsupported_grant_type", 400);
}
