import { expect, test } from "bun:test";
import { authStore, type AuthStore } from "../../packages/contracts/auth/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createPostgresAuthStorage } from "../../plugins/storage/auth/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

function storageKernel() {
  return createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresAuthStorage()],
    grants: { ...PG_GRANTS, "auth-storage-postgres": { read: [storage], provide: [authStore] } },
  });
}
test("PostgreSQL auth store consumes pairing once and revokes its token", async () => {
  const kernel = storageKernel();
  await kernel.start();
  try {
    await kernel.use(authStore, async (store) => {
      const [session, code, claim, key, other, workspaceId] = [1, 2, 3, 4, 5, 6].map(() => crypto.randomUUID()) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      const signal = NO_ABORT();
      await store.createSession(session, signal);
      const grant = await store.findSession(session, signal);
      if (!grant) throw new Error("Missing operator session");
      await store.createPairing(code, claim, signal);
      expect(
        await store.approvePairing(
          code,
          { principalId: grant.principalId, workspaceId, name: "Test", actions: ["read"], types: ["note"] },
          signal,
        ),
      ).toBe(true);
      const results = await Promise.all([
        store.claimPairing(claim, key, signal),
        store.claimPairing(claim, other, signal),
      ]);
      const issued = results.filter((id): id is string => id !== undefined);
      expect(issued).toHaveLength(1);
      expect(await store.listTokens(workspaceId, signal)).toHaveLength(1);
      expect(await store.revokeToken(workspaceId, issued[0] ?? "missing", signal)).toBe(true);
      expect(await store.findToken(results[0] ? key : other, signal)).toBeUndefined();
    });
  } finally {
    await kernel.stop();
  }
});

async function pairAgent(
  store: AuthStore,
  principalId: string,
  workspaceId: string,
  key: string,
  previous?: string,
  adapter: "cli" | "mcp" = "cli",
) {
  const signal = NO_ABORT();
  const [code, claim] = [crypto.randomUUID(), crypto.randomUUID()];
  await store.createPairing(code, claim, signal, { adapter, ...(previous ? { previous } : {}) });
  expect(
    await store.approvePairing(
      code,
      { principalId, workspaceId, name: "CLI", actions: ["read"], types: ["note"] },
      signal,
    ),
  ).toBe(true);
  const id = await store.claimPairing(claim, key, signal, workspaceId);
  expect(id).toBeDefined();
  const token = await store.findToken(key, signal);
  expect(token?.agentId).toBeDefined();
  return { id: id ?? "", agentId: token?.agentId ?? "" };
}

test("PostgreSQL auth store issues fresh token on stale previousToken and preserves rotation for valid one", async () => {
  const kernel = storageKernel();
  await kernel.start();
  try {
    await kernel.use(authStore, async (store) => {
      const signal = NO_ABORT();
      const [session, wsA, wsB] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const [staleKey, rotatedKey, foreignKey] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      await store.createSession(session, signal);
      const grant = await store.findSession(session, signal);
      if (!grant) throw new Error("Missing operator session");

      const first = await pairAgent(store, grant.principalId, wsA, staleKey, crypto.randomUUID());
      const rotated = await pairAgent(store, grant.principalId, wsA, rotatedKey, staleKey);
      expect(rotated.agentId).toBe(first.agentId);
      expect(await store.findToken(staleKey, signal)).toBeUndefined();
      expect(await store.findToken(rotatedKey, signal)).toBeDefined();

      const foreign = await pairAgent(store, grant.principalId, wsB, foreignKey, rotatedKey);
      expect(foreign.agentId).not.toBe(rotated.agentId);
      expect(await store.findToken(rotatedKey, signal)).toBeDefined();
      expect(await store.findToken(foreignKey, signal)).toBeDefined();
    });
  } finally {
    await kernel.stop();
  }
});
