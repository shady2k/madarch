import { createHash, randomBytes } from "node:crypto";
import type { Auth, AuthGrant, AuthStore } from "@madarch/contract-auth";
import { actions, text, types, validateDelegation } from "./credentials.ts";
import { createOAuthService, validResource } from "./oauth.ts";
const secret = (kind: string) => `${kind}.${randomBytes(32).toString("base64url")}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const matches = (value: string, kind: string) =>
  value.startsWith(`${kind}.`) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(kind.length + 1));
async function authenticate(store: AuthStore, raw: string, audience: string, signal: AbortSignal) {
  try {
    if (audience === "browser") return await browserGrant(store, raw, signal);
    if (audience === "client") {
      const grant = matches(raw, "client")
        ? await store.findToken(hash(raw), signal)
        : matches(raw, "oauth")
          ? await store.findAccessToken(hash(raw), signal)
          : undefined;
      return validClient(grant) ? grant : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
async function browserGrant(store: AuthStore, raw: string, signal: AbortSignal) {
  if (!matches(raw, "session")) return undefined;
  const grant = await store.findSession(hash(raw), signal);
  return grant?.workspaceId === null && Date.parse(grant.expiresAt) > Date.now() ? grant : undefined;
}
const validClient = (g: AuthGrant | undefined) =>
  g &&
  text(g.workspaceId) &&
  actions(g.actions) &&
  types(g.types) &&
  Date.parse(g.expiresAt) > Date.now() &&
  (g.resource === undefined || validResource(g.resource));
function sessions(
  s: AuthStore,
): Pick<Auth, "authenticate" | "createLoginCode" | "openLocalSession" | "login" | "logout"> {
  return {
    authenticate: (...args) => authenticate(s, ...args),
    async createLoginCode(sig) {
      const raw = secret("login");
      await s.createLoginCode(hash(raw), sig);
      return raw;
    },
    async openLocalSession(sig) {
      const raw = secret("session");
      await s.createSession(hash(raw), sig);
      return raw;
    },
    async login(code, sig) {
      if (!matches(code, "login")) return undefined;
      const raw = secret("session");
      return (await s.consumeLoginCode(hash(code), hash(raw), sig)) ? raw : undefined;
    },
    async logout(raw, sig) {
      if (matches(raw, "session")) await s.revokeSession(hash(raw), sig);
    },
  };
}
export function createService(s: AuthStore): Auth {
  return {
    ...sessions(s),
    async createPairing(sig, agent) {
      const [code, claim] = [secret("pair"), secret("claim")];
      return {
        code,
        claim,
        expiresAt: await s.createPairing(
          hash(code),
          hash(claim),
          sig,
          agent?.previous ? { ...agent, previous: hash(agent.previous) } : agent,
        ),
      };
    },
    approvePairing: async (code, d, sig) =>
      matches(code, "pair") && s.approvePairing(hash(code), validateDelegation(d), sig),
    rejectPairing: async (code, principal, sig) =>
      matches(code, "pair") && text(principal) && s.rejectPairing(hash(code), principal, sig),
    async claimPairing(claim, sig, workspaceId) {
      if (!matches(claim, "claim")) return undefined;
      const raw = secret("client");
      const id = await s.claimPairing(hash(claim), hash(raw), sig, workspaceId);
      return id ? { id, secret: raw } : undefined;
    },
    async issueToken(d, sig) {
      const raw = secret("client");
      return { id: await s.issueToken(hash(raw), validateDelegation(d), sig), secret: raw };
    },
    listTokens: (ws, sig) => s.listTokens(ws, sig),
    revokeToken: (ws, token, sig) => s.revokeToken(ws, token, sig),
    ...createOAuthService(s, { secret, hash, matches }),
  };
}
