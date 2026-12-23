import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auth, authStore, type Auth, type OAuthTokens } from "../../packages/contracts/auth/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { authOperations, createLocalAuth } from "../../plugins/auth/local/src/index.ts";
import { createPostgresAuthStorage } from "../../plugins/storage/auth/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL, withStorage } from "./pg-helpers.ts";
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const [RES, REDIR, VER] = ["https://m.example/mcp", "https://ob.example/cb", "k".repeat(48)];
const need = <T>(v: T | undefined): T => {
  if (!v) throw new Error("Expected tokens");
  return v;
};

async function withAuth<T>(fn: (svc: Auth, sig: AbortSignal) => Promise<T>): Promise<T> {
  const kernel = createKernel({
    plugins: [createLocalAuth(), createPostgresAuthStorage(), createPostgres({ connectionString: PG_URL, max: 4 })],
    grants: {
      ...PG_GRANTS,
      "auth-storage-postgres": { read: [storage.name], provide: [authStore.name] },
      "auth-local": { read: [authStore.name], provide: [auth.name, authOperations.name] },
    },
  });
  await kernel.start();
  try {
    return await kernel.use(auth, (svc) => fn(svc, NO_ABORT()));
  } finally {
    await kernel.stop();
  }
}
async function setupCode(svc: Auth, sig: AbortSignal) {
  const owner = await svc.authenticate(await svc.openLocalSession(sig), "browser", sig);
  if (!owner) throw new Error("Expected local owner");
  const [ws, client] = [
    crypto.randomUUID(),
    await svc.registerOAuthClient({ name: "OpenBot", redirectUris: [REDIR] }, sig),
  ];
  const code = await svc.issueOAuthCode(
    {
      clientId: client.id,
      principalId: owner.principalId,
      workspaceId: ws,
      resource: RES,
      actions: ["read", "create"],
      types: ["adr", "task"],
      redirectUri: REDIR,
      codeChallenge: s256(VER),
    },
    sig,
  );
  return { client, code, ex: { code, clientId: client.id, redirectUri: REDIR, resource: RES, codeVerifier: VER } };
}
async function updateSql(name: string, sql: string, params: readonly unknown[]) {
  const res = await withStorage(name, 1, (db) => db.transaction(NO_ABORT(), (tx) => tx.query(sql, params)));
  expect(res.outcome).toBe("committed");
}
const expire = (name: string, table: string, hash: string, created = true) =>
  updateSql(
    name,
    `UPDATE ${table} SET ${created ? "created_at = clock_timestamp() - interval '2 days', " : ""}expires_at = clock_timestamp() - interval '1 day' WHERE secret_hash = $1`,
    [hash],
  );
async function assertHashOnly(code: string, tok: OAuthTokens, sig: AbortSignal) {
  await withStorage("oauth_hash_check", 1, async (db) => {
    const res = await db.transaction(sig, async (tx) => {
      const rows = [
        ["auth_oauth_codes", sha(code), 1],
        ["auth_oauth_codes", code, 0],
        ["auth_access_tokens", sha(tok.accessToken), 1],
        ["auth_access_tokens", tok.accessToken, 0],
        ["auth_refresh_tokens", sha(tok.refreshToken), 1],
        ["auth_refresh_tokens", tok.refreshToken, 0],
      ] as const;
      const counts: number[] = [];
      for (const [t, v] of rows)
        counts.push((await tx.query(`SELECT secret_hash FROM ${t} WHERE secret_hash = $1`, [v])).rows.length);
      return counts;
    });
    expect(res.outcome).toBe("committed");
    if (res.outcome === "committed") expect(res.value).toEqual([1, 0, 1, 0, 1, 0]);
  });
}
test("PG OAuth store consumes codes atomically under race and stores only hashes", async () => {
  const { code, tok } = await withAuth(async (svc, sig) => {
    const { code, ex } = await setupCode(svc, sig);
    expect(await svc.exchangeOAuthCode({ ...ex, codeVerifier: "x".repeat(48) }, sig)).toBeUndefined();
    const wins = (await Promise.all([svc.exchangeOAuthCode(ex, sig), svc.exchangeOAuthCode(ex, sig)])).filter(
      (t): t is OAuthTokens => t !== undefined,
    );
    expect(wins).toHaveLength(1);
    const tok = need(wins[0]);
    const grant = await svc.authenticate(tok.accessToken, "client", sig);
    expect(grant).toMatchObject({ grantId: tok.grantId, resource: RES });
    return { code, tok };
  });
  await assertHashOnly(code, tok, NO_ABORT());
});
test("PG refresh rotation narrows without widening and replay revokes entire family (RFC 9700)", () =>
  withAuth(async (svc, sig) => {
    const { client, ex } = await setupCode(svc, sig);
    const t1 = need(await svc.exchangeOAuthCode(ex, sig));
    const base = { refreshToken: t1.refreshToken, clientId: client.id, resource: RES };
    expect(await svc.authenticate(t1.accessToken, "client", sig)).toMatchObject({ grantId: t1.grantId });
    expect(await svc.rotateOAuthToken({ ...base, clientId: crypto.randomUUID() }, sig)).toBeUndefined();
    expect(await svc.rotateOAuthToken({ ...base, resource: "https://other.example/mcp" }, sig)).toBeUndefined();
    expect(await svc.authenticate(t1.accessToken, "client", sig)).toMatchObject({ grantId: t1.grantId });
    expect(await svc.rotateOAuthToken({ ...base, actions: ["delete"] }, sig)).toBeUndefined();
    const t2 = need(await svc.rotateOAuthToken({ ...base, actions: ["read"], types: ["adr"] }, sig));
    expect(t2.grantId).toBe(t1.grantId);
    const narrow = await svc.authenticate(t2.accessToken, "client", sig);
    expect(narrow).toMatchObject({ grantId: t1.grantId, actions: ["read"], types: ["adr"] });
    expect(await svc.rotateOAuthToken({ ...base, clientId: crypto.randomUUID() }, sig)).toBeUndefined();
    expect(await svc.rotateOAuthToken({ ...base, resource: "https://other.example/mcp" }, sig)).toBeUndefined();
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toMatchObject({ grantId: t1.grantId });
    expect(await svc.rotateOAuthToken(base, sig)).toBeUndefined();
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeUndefined();
    expect(await svc.rotateOAuthToken({ ...base, refreshToken: t2.refreshToken }, sig)).toBeUndefined();
  }));
test("PG OAuth store enforces code, access, and refresh expiration and revocation", () =>
  withAuth(async (svc, sig) => {
    const { ex } = await setupCode(svc, sig);
    await expire("oauth_code_expire", "auth_oauth_codes", sha(ex.code), false);
    expect(await svc.exchangeOAuthCode(ex, sig)).toBeUndefined();
    const live = await setupCode(svc, sig);
    const tok = need(await svc.exchangeOAuthCode(live.ex, sig));
    await expire("oauth_access_expire", "auth_access_tokens", sha(tok.accessToken));
    expect(await svc.authenticate(tok.accessToken, "client", sig)).toBeUndefined();
    await expire("oauth_refresh_expire", "auth_refresh_tokens", sha(tok.refreshToken));
    const rot = { refreshToken: tok.refreshToken, clientId: live.client.id, resource: RES };
    expect(await svc.rotateOAuthToken(rot, sig)).toBeUndefined();
    const active = await setupCode(svc, sig);
    const current = need(await svc.exchangeOAuthCode(active.ex, sig));
    expect(await svc.revokeOAuthToken(current.refreshToken, "wrong-client", sig)).toBe(false);
    expect(await svc.revokeOAuthToken(current.refreshToken, active.client.id, sig)).toBe(true);
    const revoked = { refreshToken: current.refreshToken, clientId: active.client.id, resource: RES };
    expect(await svc.rotateOAuthToken(revoked, sig)).toBeUndefined();
  }));
test("PG refresh replay revokes a live successor after the used token expires", () =>
  withAuth(async (svc, sig) => {
    const { client, ex } = await setupCode(svc, sig);
    const t1 = need(await svc.exchangeOAuthCode(ex, sig));
    const rot = { refreshToken: t1.refreshToken, clientId: client.id, resource: RES };
    const t2 = need(await svc.rotateOAuthToken(rot, sig));
    await expire("oauth_used_refresh_expire", "auth_refresh_tokens", sha(t1.refreshToken));
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeDefined();
    expect(await svc.rotateOAuthToken(rot, sig)).toBeUndefined();
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeUndefined();
    expect(await svc.rotateOAuthToken({ ...rot, refreshToken: t2.refreshToken }, sig)).toBeUndefined();
    const unused = await setupCode(svc, sig);
    const t3 = need(await svc.exchangeOAuthCode(unused.ex, sig));
    await expire("oauth_unused_refresh_expire", "auth_refresh_tokens", sha(t3.refreshToken));
    const expected = { ...rot, refreshToken: t3.refreshToken, clientId: unused.client.id };
    expect(await svc.rotateOAuthToken(expected, sig)).toBeUndefined();
    expect(await svc.authenticate(t3.accessToken, "client", sig)).toBeDefined();
  }));
