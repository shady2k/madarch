import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { MemoryStore } from "./oauth-fixture.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { auth, authStore } from "../packages/contracts/auth/src/index.ts";
import type * as A from "../packages/contracts/auth/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";
const SHA_RE = /^[a-f0-9]{64}$/;
const PRINCIPAL = "11111111-1111-4111-8111-111111111111";
const RES = "https://m.example/mcp";
const REDIR = "https://ob.example/cb";
const VER = "v".repeat(48);
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
const grants = {
  "auth-local": { read: [authStore], provide: [auth, authOperations] },
  "mem-auth-store": { read: [], provide: [authStore] },
};
type RefreshRec = Pick<A.AuthGrant, "grantId" | "actions" | "types"> & {
  clientId: string;
  resource: string;
  used: boolean;
  revoked: boolean;
};
type AccessRec = A.AuthGrant & { clientId: string; revoked: boolean };
const ACCESS_GRANT = { principalId: PRINCIPAL, workspaceId: "ws-1", expiresAt: "2999-01-01", revoked: false };
const newMem = () => ({
  clients: new Map<string, A.OAuthClient>(),
  codes: new Map<string, { input: A.OAuthCodeInput; used: boolean }>(),
  access: new Map<string, AccessRec>(),
  refresh: new Map<string, RefreshRec>(),
});
type Mem = ReturnType<typeof newMem>;
const revokeAll = (st: Mem, gid: string): boolean => {
  const rows = [...st.access.values(), ...st.refresh.values()].filter((r) => r.grantId === gid);
  return rows.map((r) => (r.revoked = true)).length > 0;
};
function putPair(st: Mem, aHash: string, rHash: string, r: Omit<RefreshRec, "used" | "revoked">) {
  st.access.set(aHash, { ...r, ...ACCESS_GRANT });
  st.refresh.set(rHash, { ...r, used: false, revoked: false });
  return { grantId: r.grantId, expiresIn: 900, actions: r.actions, types: r.types };
}
function memExchange(st: Mem, i: A.OAuthExchangeStoreInput) {
  const row = st.codes.get(i.codeHash);
  if (!row || row.used || row.input.clientId !== i.clientId || row.input.redirectUri !== i.redirectUri)
    return undefined;
  if (row.input.resource !== i.resource || row.input.codeChallenge !== i.codeChallenge) return undefined;
  row.used = true;
  const granted = { ...row.input, grantId: crypto.randomUUID(), clientId: i.clientId, resource: i.resource };
  return putPair(st, i.accessHash, i.refreshHash, granted);
}
const within = (req: readonly string[] | undefined, granted: readonly string[]) =>
  req === undefined || (req.length > 0 && req.every((v) => granted.includes(v)));
const bound = (r: RefreshRec, i: A.OAuthRotateStoreInput) =>
  !r.revoked && r.clientId === i.clientId && r.resource === i.resource;
function memRotate(st: Mem, i: A.OAuthRotateStoreInput) {
  const row = st.refresh.get(i.refreshHash);
  if (!row || !bound(row, i)) return undefined;
  if (row.used) return (revokeAll(st, row.grantId), undefined);
  if (!within(i.actions, row.actions) || !within(i.types, row.types)) return undefined;
  row.used = true;
  const next = { ...row, actions: i.actions ?? row.actions, types: i.types ?? row.types };
  return putPair(st, i.nextAccessHash, i.nextRefreshHash, next);
}
function memoryOAuthStore() {
  const st = newMem();
  const store: A.AuthStore = Object.assign(new MemoryStore(), {
    registerOAuthClient: (i: Parameters<A.AuthStore["registerOAuthClient"]>[0]) => {
      const c: A.OAuthClient = { id: crypto.randomUUID(), ...i, createdAt: new Date().toISOString() };
      return Promise.resolve((st.clients.set(c.id, c), c));
    },
    findOAuthClient: (id: string) => Promise.resolve(st.clients.get(id)),
    createOAuthCode: (h: string, input: A.OAuthCodeInput) => {
      const c = st.clients.get(input.clientId);
      if (!c?.redirectUris.includes(input.redirectUri)) return Promise.reject(new Error("Invalid OAuth client"));
      st.codes.set(h, { input, used: false });
      return Promise.resolve();
    },
    exchangeOAuthCode: (i: A.OAuthExchangeStoreInput) => Promise.resolve(memExchange(st, i)),
    rotateRefreshToken: (i: A.OAuthRotateStoreInput) => Promise.resolve(memRotate(st, i)),
    findAccessToken: (h: string) => Promise.resolve(st.access.get(h)?.revoked === false ? st.access.get(h) : undefined),
    revokeOAuthToken: (h: string, cid: string) => {
      const t = st.access.get(h) ?? st.refresh.get(h);
      return Promise.resolve(t?.clientId === cid ? revokeAll(st, t.grantId) : false);
    },
  });
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "mem-auth-store", requires: [], provides: [authStore] },
    setup: (ctx) => void ctx.provide(authStore, store),
  };
  return { plugin, hashes: [...st.codes.keys(), ...st.access.keys(), ...st.refresh.keys()] };
}
const REQ_BASE = { principalId: PRINCIPAL, workspaceId: "ws-1", resource: RES, redirectUri: REDIR };
const REQ_CLAIM = { actions: ["read", "create"] as const, types: ["adr", "task"], codeChallenge: s256(VER) };
async function issueFlow(svc: A.Auth, sig: AbortSignal) {
  const client = await svc.registerOAuthClient({ name: "OpenBot", redirectUris: [REDIR] }, sig);
  expect(await svc.getOAuthClient(client.id, sig)).toEqual(client);
  expect(await svc.getOAuthClient("not-a-uuid", sig)).toBeUndefined();
  const req = { ...REQ_BASE, ...REQ_CLAIM, clientId: client.id };
  await assert.rejects(svc.issueOAuthCode({ ...req, redirectUri: "https://evil.example/cb" }, sig), /Invalid OAuth/);
  await assert.rejects(svc.issueOAuthCode({ ...req, resource: "http://m.example/mcp" }, sig), /Invalid OAuth/);
  await assert.rejects(svc.issueOAuthCode({ ...req, resource: "https://m.example/other" }, sig), /Invalid OAuth/);
  const code = await svc.issueOAuthCode(req, sig);
  const ex = { code, clientId: client.id, redirectUri: REDIR, resource: RES, codeVerifier: VER };
  expect(await svc.exchangeOAuthCode({ ...ex, codeVerifier: "x".repeat(48) }, sig)).toBeUndefined();
  expect(await svc.exchangeOAuthCode({ ...ex, resource: "https://other.example/mcp" }, sig)).toBeUndefined();
  const t1 = await svc.exchangeOAuthCode(ex, sig);
  if (!t1) throw new Error("Expected tokens");
  expect(await svc.exchangeOAuthCode(ex, sig)).toBeUndefined();
  const grant = await svc.authenticate(t1.accessToken, "client", sig);
  expect(grant).toMatchObject({ grantId: t1.grantId, workspaceId: "ws-1", resource: RES });
  expect(await svc.authenticate(t1.accessToken, "browser", sig)).toBeUndefined();
  return { code, client, t1 };
}
async function rotationFlow(svc: A.Auth, sig: AbortSignal, f: Awaited<ReturnType<typeof issueFlow>>, hashes: string[]) {
  const { client, t1, code } = f;
  const rot = { refreshToken: t1.refreshToken, clientId: client.id, resource: RES };
  expect(await svc.rotateOAuthToken({ ...rot, actions: ["delete"] as const }, sig)).toBeUndefined();
  expect(await svc.rotateOAuthToken({ ...rot, resource: "https://other.example/mcp" }, sig)).toBeUndefined();
  expect(await svc.rotateOAuthToken({ ...rot, clientId: crypto.randomUUID() }, sig)).toBeUndefined();
  const t2 = await svc.rotateOAuthToken({ ...rot, actions: ["read"], types: ["adr"] }, sig);
  if (!t2) throw new Error("Expected rotated tokens");
  expect(t2.grantId).toBe(t1.grantId);
  const next = await svc.authenticate(t2.accessToken, "client", sig);
  expect(next).toMatchObject({ grantId: t1.grantId, actions: ["read"], types: ["adr"] });
  expect(await svc.rotateOAuthToken(rot, sig)).toBeUndefined();
  expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeUndefined();
  expect(await svc.rotateOAuthToken({ ...rot, refreshToken: t2.refreshToken }, sig)).toBeUndefined();
  expect(hashes.every((h) => SHA_RE.test(h))).toBe(true);
  expect(hashes.some((h) => [code, t1.accessToken, t1.refreshToken].includes(h))).toBe(false);
}
test("local auth OAuth 2.1 enforces PKCE S256, redirect/resource checks, rotation, and hash-only storage without PG", async () => {
  const { plugin, hashes } = memoryOAuthStore();
  const kernel = createKernel({ plugins: [plugin, createLocalAuth()], grants });
  await kernel.start();
  try {
    await kernel.use(auth, async (svc) => {
      const sig = new AbortController().signal;
      const st = await issueFlow(svc, sig);
      await rotationFlow(svc, sig, st, hashes);
    });
  } finally {
    await kernel.stop();
  }
});
