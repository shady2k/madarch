import { authStore, type AuthGrant, type AuthStore, type Delegation } from "@madarch/contract-auth";
import { storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import { createOAuthStore } from "./oauth.ts";
import { OAUTH_DDL } from "./oauth-statements.ts";
import * as SQL from "./statements.ts";

type Row = Readonly<Record<string, unknown>>;
const date = (v: unknown) => (v as Date).toISOString();
const id = (row?: Row) => (typeof row?.id === "string" ? row.id : undefined);
const bind = (d: Delegation) => [d.principalId, d.workspaceId, d.name, d.actions, d.types, d.expiresAt ?? null];
const adapterOf = (v: unknown): "cli" | "mcp" | "oauth" | undefined =>
  v === "cli" || v === "mcp" || v === "oauth" ? v : undefined;
const grant = (row?: Row): AuthGrant | undefined => {
  if (!row) return undefined;
  const adapter = adapterOf(row.adapter);
  return {
    grantId: String(row.id),
    principalId: String(row.principal_id),
    workspaceId: (row.workspace_id as string | undefined) ?? null,
    actions: (row.actions as AuthGrant["actions"] | undefined) ?? [],
    types: (row.types as AuthGrant["types"] | undefined) ?? [],
    expiresAt: date(row.expires_at),
    ...(typeof row.agent_id === "string" ? { agentId: row.agent_id } : {}),
    ...(adapter === "cli" || adapter === "mcp" ? { adapter } : {}),
  };
};
const optionalDate = (v: unknown) => (v === null ? null : date(v));
const token = (r: Row): Awaited<ReturnType<AuthStore["listTokens"]>>[number] => {
  const adapter = adapterOf(r.adapter);
  return {
    id: String(r.id),
    principalId: String(r.principalId),
    workspaceId: String(r.workspaceId),
    name: String(r.name),
    actions: r.actions as Delegation["actions"],
    types: r.types as Delegation["types"],
    createdAt: date(r.createdAt),
    expiresAt: date(r.expiresAt),
    lastUsedAt: optionalDate(r.lastUsedAt),
    revokedAt: optionalDate(r.revokedAt),
    ...(adapter !== undefined ? { adapter } : {}),
    ...(typeof r.agentId === "string" ? { agentId: r.agentId } : {}),
  };
};
type StoreRun = (
  sig: AbortSignal,
  sql: string,
  ...p: unknown[]
) => Promise<readonly Readonly<Record<string, unknown>>[]>;
function pairingStore(
  run: StoreRun,
): Pick<AuthStore, "createPairing" | "pairingName" | "approvePairing" | "rejectPairing" | "claimPairing"> {
  return {
    createPairing: async (code, claim, s, agent) =>
      date(
        (agent
          ? await run(s, SQL.AGENT_PAIR, code, claim, agent.adapter, agent.previous ?? null, agent.name ?? null)
          : await run(s, SQL.PAIR, code, claim))[0]?.expires_at,
      ),
    pairingName: async (code, s) => {
      const name = (await run(s, SQL.PAIR_NAME, code))[0]?.name;
      return typeof name === "string" && name.length > 0 ? name : undefined;
    },
    approvePairing: async (code, d, s) => Boolean((await run(s, SQL.APPROVE, code, ...bind(d))).length),
    rejectPairing: async (code, principal, s) => Boolean((await run(s, SQL.REJECT, code, principal)).length),
    claimPairing: async (claim, key, s, workspaceId) =>
      id((await run(s, SQL.CLAIM, claim, key, workspaceId ?? null))[0]),
  };
}
function store(db: Storage): AuthStore {
  const run = async (sig: AbortSignal, sql: string, ...p: unknown[]) => {
    const result = await db.transaction(sig, (tx) => tx.query(sql, p));
    if (result.outcome !== "committed") throw new Error(`Auth transaction ${result.outcome}`);
    return result.value.rows;
  };
  return {
    createLoginCode: async (key, s) => {
      await run(s, SQL.LOGIN_CODE, key);
    },
    createSession: async (key, s) => {
      await run(s, SQL.LOCAL_SESSION, key);
    },
    consumeLoginCode: async (key, session, s) => Boolean((await run(s, SQL.LOGIN, key, session)).length),
    revokeSession: async (key, s) => {
      await run(s, SQL.LOGOUT, key);
    },
    findSession: async (key, s) => grant((await run(s, SQL.SESSION, key))[0]),
    findToken: async (key, s) => grant((await run(s, SQL.CLIENT, key))[0]),
    async issueToken(key, d, s) {
      const issued = id((await run(s, SQL.ISSUE, key, ...bind(d)))[0]);
      if (!issued) throw new Error("Auth token missing after issuance");
      return issued;
    },
    listTokens: async (ws, s) => (await run(s, SQL.LIST, ws)).map(token),
    revokeToken: async (ws, token, s) => Boolean((await run(s, SQL.REVOKE, ws, token)).length),
    ...pairingStore(run),
    ...createOAuthStore(db),
  };
}
export function createPostgresAuthStorage(): Plugin {
  return {
    manifest: { version: "0.1.0", id: "auth-storage-postgres", requires: [storage], provides: [authStore] },
    async setup(ctx) {
      const db = ctx.get(storage);
      if (!db) throw new Error("Auth storage unavailable");
      await db.migrate(
        "auth.storage.001",
        "6802f53d43e07579aec5b7ec0531b96a18fb82dbc7302456e33b5d1d75fdac5c",
        async (tx) => {
          for (const statement of SQL.DDL) await tx.query(statement);
        },
      );
      await db.migrate(
        "auth.storage.002",
        "a9daad88ad962fc9a1398b30b01ca9743e550ae2a86643d40d9766a86616662e",
        async (tx) => {
          for (const statement of OAUTH_DDL) await tx.query(statement);
        },
      );
      await db.migrate(
        "auth.storage.003",
        "79df9699ecaa145f7a762f58f2cfc4235289f4ca9a9d575d55e41c1ff37945cc",
        async (tx) => {
          for (const statement of SQL.AGENT_DDL) await tx.query(statement);
        },
      );
      ctx.provide(authStore, store(db));
    },
  };
}
