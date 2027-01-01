import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { auth, authStore, type AuthStore } from "../packages/contracts/auth/src/index.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
const grants = {
  "auth-local": { read: [authStore], provide: [auth, authOperations] },
  "test-auth-store": { read: [], provide: [authStore] },
};
function fakeStorage() {
  const sessions = new Set<string>();
  const unsupported = () => Promise.reject(new Error("Unexpected store call"));
  const session = {
    grantId: "sid",
    principalId: "owner",
    workspaceId: null,
    actions: [],
    types: [],
    expiresAt: "2099-01-01",
  };
  const store: AuthStore = {
    createLoginCode: unsupported,
    consumeLoginCode: unsupported,
    issueToken: unsupported,
    listTokens: unsupported,
    revokeToken: unsupported,
    findToken: unsupported,
    createPairing: unsupported,
    approvePairing: unsupported,
    rejectPairing: unsupported,
    claimPairing: unsupported,
    registerOAuthClient: unsupported,
    findOAuthClient: unsupported,
    createOAuthCode: unsupported,
    exchangeOAuthCode: unsupported,
    rotateRefreshToken: unsupported,
    findAccessToken: unsupported,
    revokeOAuthToken: unsupported,
    createSession: (key) => Promise.resolve(void sessions.add(key)),
    revokeSession: (key) => Promise.resolve(void sessions.delete(key)),
    findSession: (key) => Promise.resolve(sessions.has(key) ? session : undefined),
  };
  return { store, sessions };
}
function fakeStore(overrides: Partial<AuthStore> = {}) {
  const { store, sessions } = fakeStorage();
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "test-auth-store", requires: [], provides: [authStore] },
    setup(ctx) {
      ctx.provide(authStore, { ...store, ...overrides });
    },
  };
  return { plugin, sessions };
}
test("local auth needs only AuthStore and never passes through a raw session secret", async () => {
  const { plugin, sessions } = fakeStore();
  const kernel = createKernel({ plugins: [plugin, createLocalAuth()], grants });
  await kernel.start();
  try {
    await kernel.use(auth, async (svc) => {
      const signal = new AbortController().signal;
      const session = await svc.openLocalSession(signal);
      expect(sessions.size).toBe(1);
      expect([...sessions][0]).toMatch(/^[a-f0-9]{64}$/);
      expect(sessions.has(session)).toBe(false);
      expect(await svc.authenticate(session, "browser", signal)).toMatchObject({ principalId: "owner" });
      expect(await svc.authenticate(session, "client", signal)).toBeUndefined();
      await svc.logout(session, signal);
      expect(await svc.authenticate(session, "browser", signal)).toBeUndefined();
    });
  } finally {
    await kernel.stop();
  }
});
test("the kernel denies a storage capability request by auth-local", async () => {
  const local = createLocalAuth();
  const plugin = { ...local, manifest: { ...local.manifest, requires: [...local.manifest.requires, storage] } };
  const kernel = createKernel({ plugins: [fakeStore().plugin, plugin], grants });
  await assert.rejects(kernel.start(), /Unauthorized read service: storage/);
});
const runPrincipal = {
  principalId: "owner",
  workspaceId: "test-ws",
  runId: "run",
  automationId: "auto",
  expiresAt: "2099-01-01",
  allowedOperations: [],
  writeOperations: [],
};
const operationStore: Partial<AuthStore> = {
  issueToken: (_key, d) => Promise.resolve(d.principalId),
  listTokens: () => Promise.resolve([]),
  revokeToken: (_ws, id) => Promise.resolve(id === "token-id"),
  approvePairing: () => Promise.resolve(true),
  rejectPairing: () => Promise.resolve(true),
  pairingName: () => Promise.resolve("Test"),
  createPairing: () => Promise.resolve("2099-01-01"),
};
function authInputs(code: string) {
  return [
    { name: "Test", types: ["note"], actions: ["read"] },
    {},
    { id: "token-id" },
    { code, name: "Test", types: ["note"], actions: ["read"] },
    { code },
    { code },
  ];
}
function checkAuthOp(
  op: NonNullable<typeof authOperations.type>["operations"][number],
  input: GraphRow,
  checkExpiry: boolean,
) {
  const assertInput = createContractValidator().compile(op.inputSchema);
  const parse = (raw: GraphRow) => {
    assertInput(raw);
    if (op.validate && !op.validate(raw)) throw new Error("Invalid input");
    return raw;
  };
  if (checkExpiry) {
    expect(() => parse({ ...input, expiresAt: "invalid" })).toThrow("Invalid token expiry");
    expect(() => parse({ ...input, expiresAt: "2000-01-01" })).toThrow("Invalid token expiry");
  }
  return parse(input);
}
test("auth operations delegate only for a direct principal and validate expiry during parsing", async () => {
  const { plugin } = fakeStore(operationStore);
  const kernel = createKernel({ plugins: [plugin, createLocalAuth()], grants });
  await kernel.start();
  try {
    const signal = new AbortController().signal;
    const { code } = await kernel.use(auth, (svc) => svc.createPairing(signal));
    const ctx = { principal: { id: "owner" }, workspaceId: "test-ws", revision: "r", opaque: null, signal };
    const inputs = authInputs(code);
    await kernel.use(authOperations, async ({ operations }) => {
      expect(operations.map((op) => op.name)).toEqual([
        "auth.tokens.issue",
        "auth.tokens.list",
        "auth.tokens.revoke",
        "auth.pairing.approve",
        "auth.pairing.reject",
        "auth.pairing.hint",
      ]);
      const outputs = [
        { outcome: "committed", value: { id: "owner" } },
        [],
        { outcome: "committed", value: true },
        { outcome: "committed", value: true },
        { outcome: "committed", value: true },
        { name: "Test" },
      ];
      for (const [i, op] of operations.entries()) {
        const input = inputs[i];
        assert.ok(input);
        const parsed = checkAuthOp(op, input, i === 0 || i === 3);
        assert.partialDeepStrictEqual(await op.handler(parsed, ctx), outputs[i]);
        await assert.rejects(async () => op.handler(parsed, { ...ctx, runPrincipal }), /requires direct access/);
      }
    });
  } finally {
    await kernel.stop();
  }
});
