import { createHash } from "node:crypto";
import type * as C from "@madarch/contract-auth";
import { actions, text, types } from "./credentials.ts";

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);
const pkceS256 = (v: string) => createHash("sha256").update(v).digest("base64url");
function validUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || /[\0#]/.test(value)) return false;
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}
export function validResource(value: unknown): value is string {
  if (!validUri(value)) return false;
  const u = new URL(value);
  const ok = u.protocol === "https:" && u.pathname === "/mcp" && !!u.hostname;
  return ok && !u.username && !u.password && !u.search && !u.hash;
}
function validateClientInput(i: C.OAuthClientInput): C.OAuthClientInput {
  const uris = Array.isArray(i.redirectUris) && i.redirectUris.length > 0 && i.redirectUris.every(validUri);
  if (!text(i.name) || !uris) throw new Error("Invalid OAuth client");
  return { name: i.name.trim(), redirectUris: [...new Set(i.redirectUris)] };
}
const validCore = (i: C.OAuthCodeInput) =>
  uuid(i.clientId) && uuid(i.principalId) && text(i.workspaceId) && validUri(i.redirectUri);
function validateCodeInput(i: C.OAuthCodeInput): C.OAuthCodeInput {
  const ok =
    validCore(i) &&
    validResource(i.resource) &&
    actions(i.actions) &&
    types(i.types) &&
    CHALLENGE_RE.test(i.codeChallenge);
  if (!ok) throw new Error("Invalid OAuth authorization request");
  return i;
}
type Helpers = Readonly<{
  secret: (k: string) => string;
  hash: (v: string) => string;
  matches: (v: string, k: string) => boolean;
}>;
type Tokens = Promise<C.OAuthTokens | undefined>;
const validExchange = (h: Helpers, i: C.OAuthCodeExchange): boolean =>
  h.matches(i.code, "code") &&
  uuid(i.clientId) &&
  validUri(i.redirectUri) &&
  validResource(i.resource) &&
  VERIFIER_RE.test(i.codeVerifier);
async function exchangeCode(s: C.AuthStore, h: Helpers, i: C.OAuthCodeExchange, sig: AbortSignal): Tokens {
  if (!validExchange(h, i)) return undefined;
  const [accessToken, refreshToken] = [h.secret("oauth"), h.secret("refresh")];
  const { code, clientId, redirectUri, resource, codeVerifier } = i;
  const [a, r, challenge] = [h.hash(accessToken), h.hash(refreshToken), pkceS256(codeVerifier)];
  const base = { codeHash: h.hash(code), clientId, redirectUri, resource };
  const req = { ...base, codeChallenge: challenge, accessHash: a, refreshHash: r };
  const issued = await s.exchangeOAuthCode(req, sig);
  return issued ? { accessToken, refreshToken, ...issued } : undefined;
}
const rotateValid = (i: C.OAuthRefreshInput): boolean =>
  (i.actions === undefined || actions(i.actions)) && (i.types === undefined || types(i.types));
function rotateReq(h: Helpers, i: C.OAuthRefreshInput, nextAccess: string, nextRefresh: string) {
  const base = { refreshHash: h.hash(i.refreshToken), clientId: i.clientId, resource: i.resource };
  const extras = {
    ...(i.actions !== undefined && { actions: i.actions }),
    ...(i.types !== undefined && { types: i.types }),
  };
  return { ...base, ...extras, nextAccessHash: h.hash(nextAccess), nextRefreshHash: h.hash(nextRefresh) };
}
async function rotateToken(s: C.AuthStore, h: Helpers, i: C.OAuthRefreshInput, sig: AbortSignal): Tokens {
  const ok = h.matches(i.refreshToken, "refresh") && uuid(i.clientId) && validResource(i.resource) && rotateValid(i);
  if (!ok) return undefined;
  const [accessToken, refreshToken] = [h.secret("oauth"), h.secret("refresh")];
  const issued = await s.rotateRefreshToken(rotateReq(h, i, accessToken, refreshToken), sig);
  return issued ? { accessToken, refreshToken, ...issued } : undefined;
}
export function createOAuthService(store: C.AuthStore, h: Helpers) {
  return {
    registerOAuthClient: (i: C.OAuthClientInput, sig: AbortSignal) =>
      store.registerOAuthClient(validateClientInput(i), sig),
    getOAuthClient: (id: string, sig: AbortSignal) =>
      uuid(id) ? store.findOAuthClient(id, sig) : Promise.resolve(undefined),
    async issueOAuthCode(input: C.OAuthCodeInput, sig: AbortSignal) {
      const valid = validateCodeInput(input);
      const raw = h.secret("code");
      await store.createOAuthCode(h.hash(raw), valid, sig);
      return raw;
    },
    exchangeOAuthCode: (i: C.OAuthCodeExchange, sig: AbortSignal) => exchangeCode(store, h, i, sig),
    rotateOAuthToken: (i: C.OAuthRefreshInput, sig: AbortSignal) => rotateToken(store, h, i, sig),
    revokeOAuthToken: (token: string, clientId: string, sig: AbortSignal) =>
      uuid(clientId) && (h.matches(token, "oauth") || h.matches(token, "refresh"))
        ? store.revokeOAuthToken(h.hash(token), clientId, sig)
        : Promise.resolve(false),
  };
}
