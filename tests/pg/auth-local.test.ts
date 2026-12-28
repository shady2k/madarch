import { test, expect } from "bun:test";
import assert from "node:assert/strict";
import { auth, authStore, type Auth } from "../../packages/contracts/auth/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { authOperations, createLocalAuth } from "../../plugins/auth/local/src/index.ts";
import { createPostgresAuthStorage } from "../../plugins/storage/auth/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL, startCommitProxy } from "./pg-helpers.ts";
const start = async (url = PG_URL) => {
  const kernel = createKernel({
    plugins: [createLocalAuth(), createPostgresAuthStorage(), createPostgres({ connectionString: url, max: 4 })],
    grants: {
      ...PG_GRANTS,
      "auth-storage-postgres": { read: [storage], provide: [authStore] },
      "auth-local": { read: [authStore], provide: [auth, authOperations] },
    },
  });
  await kernel.start();
  return kernel;
};
async function pairToken(svc: Auth, ws: string, signal: AbortSignal) {
  const code = await svc.createLoginCode(signal);
  const [one, two] = await Promise.all([svc.login(code, signal), svc.login(code, signal)]);
  expect(Number(Boolean(one)) + Number(Boolean(two))).toBe(1);
  const session = one ?? two;
  if (!session) throw new Error("Expected a session");
  const operator = await svc.authenticate(session, "browser", signal);
  expect(operator?.workspaceId).toBeNull();
  expect(await svc.authenticate(session, "client", signal)).toBeUndefined();
  if (!operator) throw new Error("Expected an operator");
  const pair = await svc.createPairing(signal);
  expect(await svc.claimPairing(pair.claim, signal)).toBeUndefined();
  await svc.approvePairing(
    pair.code,
    { principalId: operator.principalId, workspaceId: ws, name: "Test", actions: ["read"], types: ["note"] },
    signal,
  );
  expect(await svc.claimPairing(pair.code, signal)).toBeUndefined();
  const claims = await Promise.all([svc.claimPairing(pair.claim, signal), svc.claimPairing(pair.claim, signal)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const issued = claims.find(Boolean);
  if (!issued) throw new Error("Expected a token");
  await svc.logout(session, signal);
  expect(await svc.authenticate(session, "browser", signal)).toBeUndefined();
  return issued;
}
test("local auth persists credentials, consumes one-time secrets and revokes access", async () => {
  const signal = NO_ABORT();
  const ws = crypto.randomUUID();
  const kernel = await start();
  const token = await kernel.use(auth, (svc) => pairToken(svc, ws, signal)).finally(() => kernel.stop());
  const restarted = await start();
  try {
    await restarted.use(auth, async (svc) => {
      expect(await svc.authenticate(token.secret, "browser", signal)).toBeUndefined();
      expect(await svc.authenticate(token.secret, "client", signal)).toMatchObject({
        grantId: token.id,
        workspaceId: ws,
        actions: ["read"],
        types: ["note"],
      });
      const [listed] = await svc.listTokens(ws, signal);
      expect(typeof listed?.createdAt).toBe("string");
      expect(typeof listed?.expiresAt).toBe("string");
      expect(typeof listed?.lastUsedAt).toBe("string");
      expect(listed?.revokedAt).toBeNull();
      await svc.authenticate(token.secret, "client", signal);
      expect((await svc.listTokens(ws, signal))[0]?.lastUsedAt).toBe(listed?.lastUsedAt);
      expect(JSON.stringify(listed).includes(token.secret)).toBe(false);
      expect(await svc.revokeToken(ws, token.id, signal)).toBe(true);
      expect(await svc.authenticate(token.secret, "client", signal)).toBeUndefined();
    });
  } finally {
    await restarted.stop();
  }
});
test("a lost commit acknowledgement neither returns a secret nor repeats issuance", async () => {
  const proxy = await startCommitProxy("drop", undefined, false);
  try {
    const kernel = await start(proxy.url);
    await kernel
      .use(auth, async (svc) => {
        const signal = NO_ABORT(),
          workspaceId = crypto.randomUUID();
        const operator = await svc.authenticate(await svc.openLocalSession(signal), "browser", signal);
        if (!operator) throw new Error("Expected an operator");
        const d = {
          principalId: operator.principalId,
          workspaceId,
          name: "Test",
          actions: ["read"],
          types: ["note"],
        } as const;
        proxy.arm();
        await assert.rejects(svc.issueToken(d, signal), /^Error: Auth transaction unknown$/);
        expect(await svc.listTokens(workspaceId, signal)).toHaveLength(1);
      })
      .finally(() => kernel.stop());
  } finally {
    await proxy.close();
  }
});

test("a workspace pairing records one decision across concurrent confirmation and rejection", async () => {
  const kernel = await start();
  try {
    await kernel.use(auth, async (svc) => {
      const signal = NO_ABORT();
      const workspaceId = crypto.randomUUID();
      const session = await svc.openLocalSession(signal);
      const operator = await svc.authenticate(session, "browser", signal);
      assert.ok(operator);
      const pair = await svc.createPairing(signal, { adapter: "cli", workspaceId });
      const decide = () => svc.pairingDecision?.(pair.claim, workspaceId, signal);
      expect(await decide()).toBe("pending");
      await assertPending(svc, workspaceId, signal, pair);
      expect(await svc.pairingDecision?.(pair.claim, "other", signal)).toBeUndefined();
      const delegation = {
        principalId: operator.principalId,
        workspaceId,
        name: "Client",
        actions: ["read"],
        types: ["note"],
      } as const;
      const [approved, rejected] = await Promise.all([
        svc.approvePairing(pair.code, delegation, signal),
        svc.rejectPairing(pair.code, operator.principalId, signal, workspaceId),
      ]);
      expect(Number(approved) + Number(rejected)).toBe(1);
      expect(await decide()).toBe(approved ? "approved" : "rejected");
      expect(await svc.pendingPairing?.(workspaceId, signal)).toBeUndefined();
      const claims = await Promise.all([
        svc.claimPairing(pair.claim, signal, workspaceId),
        svc.claimPairing(pair.claim, signal, workspaceId),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(Number(approved));
    });
  } finally {
    await kernel.stop();
  }
});

async function assertPending(
  svc: Auth,
  workspace: string,
  signal: AbortSignal,
  pair: { code: string; expiresAt: string },
) {
  expect(await svc.pendingPairing?.(workspace, signal)).toEqual({
    code: pair.code,
    adapter: "cli",
    expiresAt: pair.expiresAt,
  });
  expect(await svc.pendingPairing?.("other", signal)).toBeUndefined();
}
