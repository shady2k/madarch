import type { JsonValue } from "@madarch/contract-ui";
import type { Auth, AuthAction, OAuthClient } from "@madarch/contract-auth";
import {
  field,
  parseActions,
  parseList,
  parseTypes,
  rawField,
  text,
  canonicalTypes,
  typeMap,
  type Fields,
  type OAuthRoute,
  type TypeMap,
} from "./oauth-params.ts";

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const ACTION_SCOPE = new Set(["read", "create", "update", "delete"]);

export interface AuthorizeParams {
  readonly client: OAuthClient;
  readonly redirectUri: string;
  readonly resource: string;
  readonly codeChallenge: string;
  readonly requestState?: string;
  readonly actions: readonly AuthAction[];
  readonly types: readonly string[];
  readonly workspaceId: string;
}

type AuthorizeResult =
  | { readonly ok: true; readonly value: AuthorizeParams }
  | { readonly ok: false; readonly status: number; readonly error: string };

interface ScopeRights {
  readonly actions?: AuthAction[];
  readonly types?: string[];
}

function parseOptional<T>(
  values: string[],
  parser: (value: JsonValue | undefined) => T | undefined,
): { readonly ok: true; readonly value?: T } | { readonly ok: false } {
  if (values.length === 0) return { ok: true };
  const value = parser(values);
  return value === undefined ? { ok: false } : { ok: true, value };
}

function composeScope(actionTokens: string[], typeTokens: string[]): ScopeRights | undefined {
  const actions = parseOptional(actionTokens, parseActions);
  if (!actions.ok) return undefined;
  const types = parseOptional(typeTokens, parseTypes);
  if (!types.ok) return undefined;
  return {
    ...(actions.value !== undefined ? { actions: actions.value } : {}),
    ...(types.value !== undefined ? { types: types.value } : {}),
  };
}

function parseScope(raw: JsonValue | undefined, map: TypeMap): ScopeRights | undefined {
  if (raw === undefined) return {};
  const tokens = parseList(raw);
  if (!tokens || tokens.length === 0) return undefined;
  const actionTokens = tokens.filter((token) => ACTION_SCOPE.has(token));
  const typeTokens = tokens.filter((token) => !ACTION_SCOPE.has(token));
  const parsedTypes = typeTokens.length === 0 ? [] : parseTypes(typeTokens);
  const types = parsedTypes ? canonicalTypes(parsedTypes, map) : undefined;
  return types ? composeScope(actionTokens, types) : undefined;
}

function resolveValue<T>(
  raw: JsonValue | undefined,
  fallback: T | undefined,
  parser: (value: JsonValue | undefined) => T | undefined,
): { readonly ok: true; readonly value?: T } | { readonly ok: false } {
  if (raw === undefined) return { ok: true, ...(fallback !== undefined ? { value: fallback } : {}) };
  const value = parser(raw);
  return value === undefined ? { ok: false } : { ok: true, value };
}

function allowedTypes(value: JsonValue | undefined, map: TypeMap): string[] | undefined {
  const list = parseTypes(value);
  return list && canonicalTypes(list, map);
}

function scopeRights(fields: Fields, map: TypeMap): { actions: AuthAction[]; types: string[] } | undefined {
  const scoped = parseScope(rawField(fields, "scope"), map);
  if (!scoped) return undefined;
  const actions = resolveValue(rawField(fields, "actions"), scoped.actions, parseActions);
  if (!actions.ok) return undefined;
  const types = resolveValue(rawField(fields, "types"), scoped.types, (value) => allowedTypes(value, map));
  if (!types.ok) return undefined;
  return { actions: actions.value ?? ["read"], types: types.value ?? [...map.known] };
}

function stateValue(fields: Fields): { ok: true; value?: string } | { ok: false } {
  const raw = rawField(fields, "state");
  if (raw === undefined) return { ok: true };
  if (typeof raw !== "string" || raw.length > 1024 || raw.includes("\0")) return { ok: false };
  return { ok: true, value: raw };
}

async function clientAndRedirect(
  fields: Fields,
  auth: Auth,
  signal: AbortSignal,
): Promise<{ ok: true; client: OAuthClient; redirectUri: string } | { ok: false; error: string }> {
  const clientId = field(fields, "client_id", "clientId");
  if (!text(clientId)) return { ok: false, error: "invalid_request" };
  let client: OAuthClient | undefined;
  try {
    client = await auth.getOAuthClient(clientId, signal);
  } catch {
    client = undefined;
  }
  if (!client) return { ok: false, error: "invalid_client" };
  const redirectUri = field(fields, "redirect_uri", "redirectUri");
  if (!text(redirectUri) || !client.redirectUris.includes(redirectUri)) return { ok: false, error: "invalid_request" };
  return { ok: true, client, redirectUri };
}

function validChallenge(fields: Fields): string | undefined {
  const challenge = field(fields, "code_challenge", "codeChallenge");
  const method = field(fields, "code_challenge_method", "codeChallengeMethod");
  if (method !== "S256") return undefined;
  return challenge && CHALLENGE_RE.test(challenge) ? challenge : undefined;
}

async function validateRequest(
  fields: Fields,
  route: OAuthRoute,
  auth: Auth,
  signal: AbortSignal,
  workspaceId: string,
  types: TypeMap,
): Promise<{ ok: true; value: AuthorizeParams } | { ok: false; error: string }> {
  const clientResult = await clientAndRedirect(fields, auth, signal);
  if (!clientResult.ok) return clientResult;
  if (field(fields, "response_type", "responseType") !== "code")
    return { ok: false, error: "unsupported_response_type" };
  const challenge = validChallenge(fields);
  if (!challenge) return { ok: false, error: "invalid_request" };
  if (field(fields, "resource") !== route.resource) return { ok: false, error: "invalid_target" };
  const state = stateValue(fields);
  if (!state.ok) return { ok: false, error: "invalid_request" };
  const rights = scopeRights(fields, types);
  if (!rights) return { ok: false, error: "invalid_request" };
  return {
    ok: true,
    value: {
      client: clientResult.client,
      redirectUri: clientResult.redirectUri,
      resource: route.resource,
      codeChallenge: challenge,
      ...(state.value !== undefined ? { requestState: state.value } : {}),
      actions: rights.actions,
      types: rights.types,
      workspaceId,
    },
  };
}

export async function validateAuthorize(
  fields: Fields,
  route: OAuthRoute,
  auth: Auth,
  signal: AbortSignal,
): Promise<AuthorizeResult> {
  const scope = route.scope?.();
  const types = typeMap(route);
  if (!scope || !text(scope.workspaceId) || types.known.length === 0)
    return { ok: false, status: 503, error: "temporarily_unavailable" };
  const result = await validateRequest(fields, route, auth, signal, scope.workspaceId, types);
  return result.ok ? { ok: true, value: result.value } : { ok: false, status: 400, error: result.error };
}
