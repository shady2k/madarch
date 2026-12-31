import { createHash, randomBytes } from "node:crypto";
import type { Auth, AuthGrant, AuthStore } from "@madarch/contract-auth";
import { actions, text, types, validateDelegation } from "./credentials.ts";
import { createOAuthService, validResource } from "./oauth.ts";
const secret = (kind: string) => `${kind}.${randomBytes(32).toString("base64url")}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const matches = (value: string, kind: string) =>
  value.startsWith(`${kind}.`) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(kind.length + 1));
const PAIR_CODE_RE = /^[A-Z]{4}-[0-9]{4}$/;
const validPairCode = (value: string) => PAIR_CODE_RE.test(value) || matches(value, "pair");
const canonicalPairCode = (value: string) => (/^[a-z]{4}-[0-9]{4}$/i.test(value) ? value.toUpperCase() : value);
const pairCode = () => {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const chars = [...randomBytes(8)].map((byte, index) =>
    index < 4 ? letters[byte % letters.length] : String(byte % 10),
  );
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
};
async function inspectRejected(
  store: AuthStore,
  raw: string,
  audience: string,
  signal: AbortSignal,
) {
  try {
    if (audience !== "client") return undefined;
    if (matches(raw, "client") && store.inspectToken) {
      const row = await store.inspectToken(hash(raw), signal);
      if (!row) return undefined;
      const expired = Date.parse(row.expiresAt) <= Date.now();
      if (!row.revokedAt && !expired) return undefined;
      return {
        reason: row.revokedAt ? ("revoked" as const) : ("expired" as const),
        workspaceId: row.workspaceId,
        clientId: row.id,
        clientName: row.name,
        channel: row.adapter === "mcp" ? ("mcp" as const) : ("cli" as const),
        expiresAt: row.expiresAt,
      };
    }
    if (matches(raw, "oauth") && store.inspectAccessToken) {
      const row = await store.inspectAccessToken(hash(raw), signal);
      if (!row) return undefined;
      const expired = Date.parse(row.expiresAt) <= Date.now();
      if (!row.revoked && !expired) return undefined;
      return {
        reason: row.revoked ? ("revoked" as const) : ("expired" as const),
        workspaceId: row.workspaceId,
        clientId: row.clientId,
        clientName: row.clientName,
        channel: "mcp" as const,
        expiresAt: row.expiresAt,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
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
): Pick<Auth, "authenticate" | "inspectRejected" | "createLoginCode" | "openLocalSession" | "login" | "logout"> {
  return {
    authenticate: (...args) => authenticate(s, ...args),
    inspectRejected: (...args) => inspectRejected(s, ...args),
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
function authPairing(
  s: AuthStore,
): Pick<
  Auth,
  "createPairing" | "pairingHint" | "approvePairing" | "rejectPairing" | "pairingDecision" | "claimPairing"
> {
  return {
    async createPairing(sig, agent) {
      const [code, claim] = [pairCode(), secret("claim")];
      const input = agent?.previous ? { ...agent, previous: hash(agent.previous) } : agent;
      return { code, claim, expiresAt: await s.createPairing(hash(code), hash(claim), sig, input, code) };
    },
    async pairingHint(code, sig) {
      const canonical = canonicalPairCode(code);
      return validPairCode(canonical) ? s.pairingName?.(hash(canonical), sig) : undefined;
    },
    approvePairing: async (code, d, sig) => {
      const canonical = canonicalPairCode(code);
      return validPairCode(canonical) && s.approvePairing(hash(canonical), validateDelegation(d), sig, canonical);
    },
    rejectPairing: async (code, principal, sig, workspaceId) => {
      const canonical = canonicalPairCode(code);
      return (
        validPairCode(canonical) &&
        text(principal) &&
        s.rejectPairing(hash(canonical), principal, sig, workspaceId, canonical)
      );
    },
    async pairingDecision(claim, workspace, sig) {
      return matches(claim, "claim") ? s.pairingDecision?.(hash(claim), workspace, sig) : undefined;
    },
    async claimPairing(claim, sig, workspaceId) {
      if (!matches(claim, "claim")) return undefined;
      const raw = secret("client");
      const id = await s.claimPairing(hash(claim), hash(raw), sig, workspaceId);
      return id ? { id, secret: raw } : undefined;
    },
  };
}
export function createService(s: AuthStore): Auth {
  return {
    ...sessions(s),
    ...authPairing(s),
    pendingPairing: async (workspace, signal) => s.pendingPairing?.(workspace, signal),
    async issueToken(d, sig) {
      const raw = secret("client");
      return { id: await s.issueToken(hash(raw), validateDelegation(d), sig), secret: raw };
    },
    listTokens: (ws, sig) => s.listTokens(ws, sig),
    revokeToken: (ws, token, sig) => s.revokeToken(ws, token, sig),
    ...createOAuthService(s, { secret, hash, matches }),
  };
}
