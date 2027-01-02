import { z } from "zod";
import { jsonObject } from "@madarch/contract-ui";
import type { JsonValue, JsonObject } from "@madarch/contract-ui";
import type { Auth, AuthAction } from "@madarch/contract-auth";
import { canonicalEntityTypes, legacyEntityTypes, type EntityTypeMap } from "@madarch/contract-operations";

export type Fields = JsonObject;
export type OAuthRoute = Readonly<{
  readonly auth: () => Auth | undefined;
  readonly scope?: () => Readonly<{ workspaceId: string; revision: string }> | undefined;
  readonly types: () => EntityTypeMap;
  readonly resource: string;
  readonly origin?: string;
}>;
export type TypeMap = EntityTypeMap;
export const typeMap = (route: OAuthRoute): TypeMap => route.types();
export const canonicalTypes = canonicalEntityTypes;
export const legacyTypes = legacyEntityTypes;
const ACTION_NAMES = new Set(["read", "create", "update", "delete"]);
const RESPONSE_CODE: string = "code";

export const text = (value: JsonValue | undefined): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim().length > 0 &&
  !value.includes("\0");

export function rawField(fields: Fields, ...names: string[]): JsonValue | undefined {
  for (const name of names) {
    if (Object.hasOwn(fields, name)) return fields[name];
  }
  return undefined;
}

export function field(fields: Fields, ...names: string[]): string | undefined {
  const value = rawField(fields, ...names);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === "string");
    if (typeof first === "string") return first;
  }
  return undefined;
}

const split = (value: string): string[] =>
  value
    .trim()
    .split(/[\s,]+/)
    .filter((item) => item.length > 0);

export function parseList(value: JsonValue | undefined): string[] | undefined {
  if (typeof value === "string") return split(value);
  if (Array.isArray(value) && value.every((item): item is string => typeof item === "string"))
    return value.flatMap(split);
  return undefined;
}

export function parseActions(value: JsonValue | undefined): AuthAction[] | undefined {
  const list = parseList(value);
  if (!list || list.length === 0 || list.length > 4) return undefined;
  const unique = [...new Set(list)];
  return unique.every((item) => ACTION_NAMES.has(item)) ? (unique as AuthAction[]) : undefined;
}

export function parseTypes(value: JsonValue | undefined): string[] | undefined {
  const list = parseList(value);
  if (!list || list.length === 0 || list.length > 256) return undefined;
  const unique = [...new Set(list)];
  return unique.every((item) => text(item) && !item.includes("*")) ? unique : undefined;
}

function fromSearch(params: URLSearchParams): Fields | undefined {
  const fields: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (Object.hasOwn(fields, key)) return undefined;
    fields[key] = value;
  }
  return fields;
}

export function queryFields(url: URL): Fields | undefined {
  return fromSearch(url.searchParams);
}

async function readJson(request: Request): Promise<Fields | undefined> {
  try {
    return jsonObject(z.json().parse(await request.json()));
  } catch {
    return undefined;
  }
}

async function readForm(request: Request): Promise<Fields | undefined> {
  try {
    const raw = await request.text();
    return raw.length > 65536 ? undefined : fromSearch(new URLSearchParams(raw));
  } catch {
    return undefined;
  }
}

export async function readFields(request: Request): Promise<Fields | undefined> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/json") return readJson(request);
  if (type !== "" && type !== "application/x-www-form-urlencoded") return undefined;
  return readForm(request);
}

export function mergeFields(query: Fields, body: Fields): Fields | undefined {
  if (Object.keys(body).some((key) => Object.hasOwn(query, key))) return undefined;
  return { ...query, ...body };
}

export function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  const jsonAccepted = accept.includes("application/json");
  const htmlAccepted = accept.includes("text/html");
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (jsonAccepted && !htmlAccepted) || type === "application/json";
}

export const json = (data: JsonValue, status = 200, extra: Record<string, string> = {}): Response =>
  Response.json(data, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });

export const oauthError = (error: string, status: number): Response => json({ error }, status);

const issuerOf = (route: OAuthRoute): string => new URL(route.resource).origin;
const scopes = ["read", "create", "update", "delete"];

export function protectedMetadata(route: OAuthRoute) {
  const issuer = issuerOf(route);
  return {
    resource: route.resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: scopes,
  };
}

export function authorizationMetadata(route: OAuthRoute) {
  const issuer = issuerOf(route);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: [RESPONSE_CODE],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: scopes,
  };
}
