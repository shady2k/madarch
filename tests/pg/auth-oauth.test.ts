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
  return { client, code, ws, ex: { code, clientId: client.id, redirectUri: REDIR, resource: RES, codeVerifier: VER } };
}
async function assertHashOnly(code: string, tok: OAuthTokens, sig: AbortSignal) {
  await withStorage("oauth_hash_check", 1, async (db) => {
    const res = await db.transaction(sig, async (tx) => {
      const pairs = [
        ["auth_oauth_codes", sha(code)],
        ["auth_access_tokens", sha(tok.accessToken)],
        ["auth_refresh_tokens", sha(tok.refreshToken)],
        ["auth_access_tokens", tok.accessToken],
      ] as const;
      const counts: number[] = [];
      for (const [t, v] of pairs)
        counts.push((await tx.query(`SELECT secret_hash FROM ${t} WHERE secret_hash = $1`, [v])).rows.length);
      return counts;
    });
    expect(res.outcome).toBe("committed");
    if (res.outcome === "committed") expect(res.value).toEqual([1, 1, 1, 0]);
  });
}
test("PG OAuth store consumes codes atomically under race and stores only hashes", async () => {
  const { code, tok } = await withAuth(async (svc, sig) => {
    const { code, ws, ex } = await setupCode(svc, sig);
    expect(await svc.exchangeOAuthCode({ ...ex, codeVerifier: "x".repeat(48) }, sig)).toBeUndefined();
    const wins = (await Promise.all([svc.exchangeOAuthCode(ex, sig), svc.exchangeOAuthCode(ex, sig)])).filter(
      (t): t is OAuthTokens => t !== undefined,
    );
    expect(wins).toHaveLength(1);
    const tok = wins[0];
    if (!tok) throw new Error("Expected winning token");
    expect(await svc.authenticate(tok.accessToken, "client", sig)).toMatchObject({ workspaceId: ws, resource: RES });
    return { code, tok };
  });
  await assertHashOnly(code, tok, NO_ABORT());
});
test("PG refresh rotation narrows without widening and replay revokes entire family (RFC 9700)", () =>
  withAuth(async (svc, sig) => {
    const { client, ex } = await setupCode(svc, sig);
    const t1 = await svc.exchangeOAuthCode(ex, sig);
    if (!t1) throw new Error("Expected initial tokens");
    const base = { refreshToken: t1.refreshToken, clientId: client.id, resource: RES };
    expect(await svc.rotateOAuthToken({ ...base, actions: ["delete"] }, sig)).toBeUndefined();
    const t2 = await svc.rotateOAuthToken({ ...base, actions: ["read"], types: ["adr"] }, sig);
    if (!t2) throw new Error("Expected rotated tokens");
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toMatchObject({ actions: ["read"], types: ["adr"] });
    expect(await svc.rotateOAuthToken(base, sig)).toBeUndefined();
    expect(await svc.authenticate(t2.accessToken, "client", sig)).toBeUndefined();
    expect(await svc.rotateOAuthToken({ ...base, refreshToken: t2.refreshToken }, sig)).toBeUndefined();
  }));
test("PG OAuth store enforces expiration and revocation", () =>
  withAuth(async (svc, sig) => {
    const { client, ex } = await setupCode(svc, sig);
    const tok = await svc.exchangeOAuthCode(ex, sig);
    if (!tok) throw new Error("Expected tokens");
    await withStorage("oauth_expire", 1, (db) =>
      db.transaction(sig, (tx) =>
        tx.query(
          "UPDATE auth_access_tokens SET expires_at = created_at + interval '1 millisecond' WHERE secret_hash = $1",
          [sha(tok.accessToken)],
        ),
      ),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(await svc.authenticate(tok.accessToken, "client", sig)).toBeUndefined();
    expect(await svc.revokeOAuthToken(tok.refreshToken, "wrong-client", sig)).toBe(false);
    expect(await svc.revokeOAuthToken(tok.refreshToken, client.id, sig)).toBe(true);
    expect(
      await svc.rotateOAuthToken({ refreshToken: tok.refreshToken, clientId: client.id, resource: RES }, sig),
    ).toBeUndefined();
  }));
