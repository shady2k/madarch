import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  auth,
  authStore,
  type Auth,
  type AuthGrant,
  type AuthStore,
  type OAuthClient,
  type OAuthExchangeStoreInput,
  type OAuthRotateStoreInput,
} from "../packages/contracts/auth/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";

const [SHA_RE, RES, REDIR, VER] = [/^[a-f0-9]{64}$/, "https://m.example/mcp", "https://ob.example/cb", "v".repeat(48)];
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
const grants = {
  "auth-local": { read: [authStore.name], provide: [auth.name, authOperations.name] },
  "mem-auth-store": { read: [], provide: [authStore.name] },
};
type CodeRec = { input: Parameters<AuthStore["createOAuthCode"]>[1]; used: boolean };
type AccessRec = AuthGrant & { clientId: string; revoked: boolean };
type RefreshRec = Pick<AuthGrant, "grantId" | "actions" | "types"> & {
  clientId: string;
  resource: string;
  used: boolean;
  revoked: boolean;
};
type Mem = {
  clients: Map<string, OAuthClient>;
  codes: Map<string, CodeRec>;
  access: Map<string, AccessRec>;
  refresh: Map<string, RefreshRec>;
  hashes: string[];
};
const revokeAll = (st: Mem, gid: string): boolean => {
  let hit = false;
  for (const a of st.access.values()) if (a.grantId === gid && !a.revoked) [a.revoked, hit] = [true, true];
  for (const r of st.refresh.values()) if (r.grantId === gid && !r.revoked) [r.revoked, hit] = [true, true];
  return hit;
};
const putPair = (st: Mem, aHash: string, rHash: string, r: Omit<RefreshRec, "used" | "revoked">) => {
  st.hashes.push(aHash, rHash);
  st.access.set(aHash, {
    ...r,
    principalId: "owner",
    workspaceId: "ws-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    revoked: false,
  });
  st.refresh.set(rHash, { ...r, used: false, revoked: false });
  return { grantId: r.grantId, expiresIn: 900, actions: r.actions, types: r.types };
};
function memExchange(st: Mem, i: OAuthExchangeStoreInput) {
  const row = st.codes.get(i.codeHash);
  const ok =
    row &&
    !row.used &&
    row.input.clientId === i.clientId &&
    row.input.redirectUri === i.redirectUri &&
    row.input.resource === i.resource &&
    row.input.codeChallenge === i.codeChallenge;
  if (!ok) return undefined;
  row.used = true;
  const { actions, types } = row.input;
  return putPair(st, i.accessHash, i.refreshHash, {
    grantId: crypto.randomUUID(),
    clientId: i.clientId,
    resource: i.resource,
    actions,
    types,
  });
}
const canRotate = (r: RefreshRec, i: OAuthRotateStoreInput): boolean =>
  !r.revoked &&
  r.clientId === i.clientId &&
  r.resource === i.resource &&
  !i.actions?.some((a) => !r.actions.includes(a)) &&
  !i.types?.some((t) => !r.types.includes(t));
function memRotate(st: Mem, i: OAuthRotateStoreInput) {
  const row = st.refresh.get(i.refreshHash);
  if (!row) return undefined;
  if (row.used) return (revokeAll(st, row.grantId), undefined);
  if (!canRotate(row, i)) return undefined;
  row.used = true;
  return putPair(st, i.nextAccessHash, i.nextRefreshHash, {
    ...row,
    actions: i.actions ?? row.actions,
    types: i.types ?? row.types,
  });
}
const UNUSED =
  "createLoginCode,consumeLoginCode,createSession,revokeSession,findSession,findToken,issueToken,listTokens,revokeToken,createPairing,approvePairing,rejectPairing,claimPairing";
function memoryOAuthStore() {
  const u = () => Promise.reject(new Error("Unexpected store call"));
  const st: Mem = { clients: new Map(), codes: new Map(), access: new Map(), refresh: new Map(), hashes: [] };
  const store = {
    ...Object.fromEntries(UNUSED.split(",").map((k) => [k, u])),
    registerOAuthClient: (i: Parameters<AuthStore["registerOAuthClient"]>[0]) => {
      const c: OAuthClient = { id: crypto.randomUUID(), ...i, createdAt: new Date().toISOString() };
      return Promise.resolve((st.clients.set(c.id, c), c));
    },
    findOAuthClient: (id: string) => Promise.resolve(st.clients.get(id)),
    createOAuthCode: (h: string, input: Parameters<AuthStore["createOAuthCode"]>[1]) =>
      Promise.resolve(void (st.hashes.push(h), st.codes.set(h, { input, used: false }))),
    exchangeOAuthCode: (i: OAuthExchangeStoreInput) => Promise.resolve(memExchange(st, i)),
    rotateRefreshToken: (i: OAuthRotateStoreInput) => Promise.resolve(memRotate(st, i)),
    findAccessToken: (h: string) => Promise.resolve(st.access.get(h)?.revoked === false ? st.access.get(h) : undefined),
    revokeOAuthToken: (h: string, cid: string) => {
      const t = st.access.get(h) ?? st.refresh.get(h);
      return Promise.resolve(t?.clientId === cid ? revokeAll(st, t.grantId) : false);
    },
  } as unknown as AuthStore;
  const plugin = {
    manifest: { id: "mem-auth-store", requires: [], provides: [authStore.name] },
    setup: (ctx: { provide: (t: typeof authStore, v: AuthStore) => unknown }) => void ctx.provide(authStore, store),
  };
  return { plugin, hashes: st.hashes };
}
async function runOAuthFlow(svc: Auth, hashes: string[]) {
  const sig = new AbortController().signal;
  const client = await svc.registerOAuthClient({ name: "OpenBot", redirectUris: [REDIR] }, sig);
  expect(await svc.getOAuthClient(client.id, sig)).toEqual(client);
  const req = {
    clientId: client.id,
    principalId: "owner",
    workspaceId: "ws-1",
    resource: RES,
    actions: ["read", "create"] as const,
    types: ["adr", "task"],
    redirectUri: REDIR,
    codeChallenge: s256(VER),
  };
  const code = await svc.issueOAuthCode(req, sig);
  await assert.rejects(svc.issueOAuthCode({ ...req, redirectUri: "https://evil.example/cb" }, sig), /Invalid OAuth/);
  const ex = { code, clientId: client.id, redirectUri: REDIR, resource: RES, codeVerifier: VER };
  expect(await svc.exchangeOAuthCode({ ...ex, codeVerifier: "x".repeat(48) }, sig)).toBeUndefined();
  expect(await svc.exchangeOAuthCode({ ...ex, resource: "https://other.example/mcp" }, sig)).toBeUndefined();
  const t1 = await svc.exchangeOAuthCode(ex, sig);
  if (!t1) throw new Error("Expected tokens");
  expect(await svc.exchangeOAuthCode(ex, sig)).toBeUndefined();
  expect(await svc.authenticate(t1.accessToken, "client", sig)).toMatchObject({ workspaceId: "ws-1", resource: RES });
  expect(await svc.authenticate(t1.accessToken, "browser", sig)).toBeUndefined();
  const rot = { refreshToken: t1.refreshToken, clientId: client.id, resource: RES };
  expect(await svc.rotateOAuthToken({ ...rot, actions: ["delete"] }, sig)).toBeUndefined();
  const t2 = await svc.rotateOAuthToken({ ...rot, actions: ["read"], types: ["adr"] }, sig);
  if (!t2) throw new Error("Expected rotated tokens");
  expect(await svc.rotateOAuthToken(rot, sig)).toBeUndefined();
  expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeUndefined();
  expect(hashes.every((h) => SHA_RE.test(h))).toBe(true);
  expect(hashes.some((h) => [code, t1.accessToken, t1.refreshToken].includes(h))).toBe(false);
}
test("local auth OAuth 2.1 enforces PKCE S256, redirect/resource checks, rotation, and hash-only storage without PG", async () => {
  const { plugin, hashes } = memoryOAuthStore();
  const kernel = createKernel({ plugins: [plugin, createLocalAuth()], grants });
  await kernel.start();
  try {
    await kernel.use(auth, (svc) => runOAuthFlow(svc, hashes));
  } finally {
    await kernel.stop();
  }
});
