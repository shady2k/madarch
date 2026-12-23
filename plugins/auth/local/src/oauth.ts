import { createHash } from "node:crypto";
import type {
  AuthStore,
  OAuthClientInput,
  OAuthCodeExchange,
  OAuthCodeInput,
  OAuthRefreshInput,
  OAuthTokens,
} from "@madarch/contract-auth";
import { actions, text, types } from "./credentials.ts";

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const pkceS256 = (v: string) => createHash("sha256").update(v).digest("base64url");
export function validUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048 || /[\0#]/.test(value)) return false;
  try {
    const p = new URL(value).protocol;
    return p === "https:" || p === "http:";
  } catch {
    return false;
  }
}
function validateClientInput(i: OAuthClientInput): OAuthClientInput {
  const uris = Array.isArray(i.redirectUris) && i.redirectUris.length > 0 && i.redirectUris.length <= 16;
  if (!text(i.name) || !uris || !i.redirectUris.every(validUri)) throw new Error("Invalid OAuth client");
  return { name: i.name.trim(), redirectUris: [...new Set(i.redirectUris)] };
}
function validateCodeInput(i: OAuthCodeInput): OAuthCodeInput {
  const ok =
    [i.clientId, i.principalId, i.workspaceId].every(text) &&
    validUri(i.redirectUri) &&
    validUri(i.resource) &&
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
async function exchangeCode(
  s: AuthStore,
  h: Helpers,
  i: OAuthCodeExchange,
  sig: AbortSignal,
): Promise<OAuthTokens | undefined> {
  const ok =
    h.matches(i.code, "code") &&
    text(i.clientId) &&
    validUri(i.redirectUri) &&
    validUri(i.resource) &&
    VERIFIER_RE.test(i.codeVerifier);
  if (!ok) return undefined;
  const [accessToken, refreshToken] = [h.secret("oauth"), h.secret("refresh")];
  const req = {
    codeHash: h.hash(i.code),
    clientId: i.clientId,
    redirectUri: i.redirectUri,
    resource: i.resource,
    codeChallenge: pkceS256(i.codeVerifier),
    accessHash: h.hash(accessToken),
    refreshHash: h.hash(refreshToken),
  };
  const issued = await s.exchangeOAuthCode(req, sig);
  return issued ? { accessToken, refreshToken, ...issued } : undefined;
}
const optionalScopeOk = (i: OAuthRefreshInput): boolean =>
  (i.actions === undefined || actions(i.actions)) && (i.types === undefined || types(i.types));
const rotateReq = (h: Helpers, i: OAuthRefreshInput, nextAccess: string, nextRefresh: string) => ({
  refreshHash: h.hash(i.refreshToken),
  clientId: i.clientId,
  resource: i.resource,
  ...(i.actions !== undefined ? { actions: i.actions } : {}),
  ...(i.types !== undefined ? { types: i.types } : {}),
  nextAccessHash: h.hash(nextAccess),
  nextRefreshHash: h.hash(nextRefresh),
});
async function rotateToken(
  s: AuthStore,
  h: Helpers,
  i: OAuthRefreshInput,
  sig: AbortSignal,
): Promise<OAuthTokens | undefined> {
  if (!h.matches(i.refreshToken, "refresh") || !text(i.clientId) || !validUri(i.resource) || !optionalScopeOk(i)) {
    return undefined;
  }
  const [accessToken, refreshToken] = [h.secret("oauth"), h.secret("refresh")];
  const issued = await s.rotateRefreshToken(rotateReq(h, i, accessToken, refreshToken), sig);
  return issued ? { accessToken, refreshToken, ...issued } : undefined;
}
export function createOAuthService(store: AuthStore, h: Helpers) {
  return {
    registerOAuthClient: (i: OAuthClientInput, sig: AbortSignal) =>
      store.registerOAuthClient(validateClientInput(i), sig),
    getOAuthClient: (id: string, sig: AbortSignal) =>
      text(id) ? store.findOAuthClient(id, sig) : Promise.resolve(undefined),
    async issueOAuthCode(input: OAuthCodeInput, sig: AbortSignal) {
      const valid = validateCodeInput(input);
      const client = await store.findOAuthClient(valid.clientId, sig);
      if (!client?.redirectUris.includes(valid.redirectUri)) throw new Error("Invalid OAuth client");
      const raw = h.secret("code");
      await store.createOAuthCode(h.hash(raw), valid, sig);
      return raw;
    },
    exchangeOAuthCode: (i: OAuthCodeExchange, sig: AbortSignal) => exchangeCode(store, h, i, sig),
    rotateOAuthToken: (i: OAuthRefreshInput, sig: AbortSignal) => rotateToken(store, h, i, sig),
    revokeOAuthToken: (token: string, clientId: string, sig: AbortSignal) =>
      text(clientId) && (h.matches(token, "oauth") || h.matches(token, "refresh"))
        ? store.revokeOAuthToken(h.hash(token), clientId, sig)
        : Promise.resolve(false),
  };
}
