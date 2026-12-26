import { platformEvents, type JsonValue, type PlatformEvents } from "@madarch/contract-queue";
import {
  authStore,
  pairingRequested,
  pairingResolved,
  tokensChanged,
  tokenRejected,
  type AuthGrant,
  type AuthStore,
  type Delegation,
} from "@madarch/contract-auth";
import { storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import { createOAuthStore } from "./oauth.ts";
import { OAUTH_DDL } from "./oauth-statements.ts";
import * as SQL from "./statements.ts";
import { INSPECT_ACCESS } from "./oauth-statements.ts";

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
  changed: ((handle: symbol, rows: readonly Row[]) => Promise<void>) | undefined,
  sql: string,
  ...p: unknown[]
) => Promise<readonly Readonly<Record<string, unknown>>[]>;
function pairingStore(
  run: StoreRun,
  publish: Publisher,
): Pick<
  AuthStore,
  "createPairing" | "pairingName" | "approvePairing" | "rejectPairing" | "claimPairing" | "pairingDecision"
> {
  return {
    createPairing: createPairing(run, publish),
    pairingName: async (code, s) => {
      const rows = await run(s, undefined, SQL.PAIR_NAME, code);
      const name = rows[0]?.name;
      return rows.length ? (typeof name === "string" ? name : "") : undefined;
    },
    approvePairing: async (code, d, s, requestCode) =>
      (await run(s, resolved(publish, d.workspaceId, requestCode, "approved"), SQL.APPROVE, code, ...bind(d))).length >
      0,
    rejectPairing: async (code, principal, s, workspaceId, requestCode) =>
      (
        await run(
          s,
          resolved(publish, workspaceId, requestCode, "rejected"),
          SQL.REJECT,
          code,
          principal,
          workspaceId ?? null,
        )
      ).length > 0,
    pairingDecision: async (claim, workspace, s) => {
      const value = (await run(s, undefined, SQL.PAIR_DECISION, claim, workspace))[0]?.decision;
      return typeof value === "string" ? value : undefined;
    },
    claimPairing: claimPairing(run, publish),
  };
}
function claimPairing(run: StoreRun, publish: Publisher): AuthStore["claimPairing"] {
  return async (claim, key, s, workspaceId) =>
    id(
      (
        await run(s, publishChange(publish, tokensChanged, workspaceId, {}), SQL.CLAIM, claim, key, workspaceId ?? null)
      )[0],
    );
}
function createPairing(run: StoreRun, publish: Publisher): AuthStore["createPairing"] {
  return async (code, claim, s, agent, requestCode) =>
    date(
      (agent
        ? await run(
            s,
            async (handle, rows) => {
              const expiresAt = rows[0]?.expires_at;
              if (agent.workspaceId && requestCode)
                await publish(handle, pairingRequested, agent.workspaceId, {
                  code: requestCode,
                  adapter: agent.adapter,
                  expiresAt: date(expiresAt),
                });
            },
            SQL.AGENT_PAIR,
            code,
            claim,
            agent.adapter,
            agent.previous ?? null,
            agent.name ?? null,
            agent.workspaceId ?? null,
            agent.workspaceId ? (requestCode ?? null) : null,
          )
        : await run(s, undefined, SQL.PAIR, code, claim))[0]?.expires_at,
    );
}
function resolved(publish: Publisher, workspace: string | undefined, code: string | undefined, decision: string) {
  return code && !code.startsWith("pair.")
    ? publishChange(publish, pairingResolved, workspace, { code, decision })
    : undefined;
}
type Topic = typeof pairingRequested | typeof pairingResolved | typeof tokensChanged;
type Publisher = (handle: symbol, topic: Topic, workspaceId: string, payload: JsonValue) => Promise<void>;
function publishChange(publish: Publisher, topic: Topic, workspaceId: string | undefined, payload: JsonValue) {
  return async (handle: symbol, rows: readonly Row[]) => {
    if (workspaceId && rows.length) await publish(handle, topic, workspaceId, payload);
  };
}

function pendingPairing(run: StoreRun): NonNullable<AuthStore["pendingPairing"]> {
  return async (workspace, signal) => {
    const [row] = await run(signal, undefined, SQL.PAIR_PENDING, workspace);
    if (typeof row?.request_code !== "string" || (row.adapter !== "cli" && row.adapter !== "mcp")) return undefined;
    return { code: row.request_code, adapter: row.adapter, expiresAt: date(row.expires_at) };
  };
}
function publisher(events?: PlatformEvents): Publisher {
  return async (handle, topic, workspaceId, payload) => {
    await events?.stage(handle, {
      id: crypto.randomUUID(),
      topic: topic.id,
      version: topic.eventVersion,
      workspaceId,
      payload,
    });
  };
}
function store(db: Storage, events?: PlatformEvents): AuthStore {
  const publish = publisher(events);
  const run: StoreRun = async (sig, changed, sql, ...p) => {
    const result = await db.transaction(sig, async (tx, handle) => {
      const { rows } = await tx.query(sql, p);
      await changed?.(handle, rows);
      return rows;
    });
    if (result.outcome !== "committed") throw new Error(`Auth transaction ${result.outcome}`);
    return result.value;
  };
  return {
    createLoginCode: async (key, s) => {
      await run(s, undefined, SQL.LOGIN_CODE, key);
    },
    createSession: async (key, s) => {
      await run(s, undefined, SQL.LOCAL_SESSION, key);
    },
    consumeLoginCode: async (key, session, s) => Boolean((await run(s, undefined, SQL.LOGIN, key, session)).length),
    revokeSession: async (key, s) => {
      await run(s, undefined, SQL.LOGOUT, key);
    },
    findSession: async (key, s) => grant((await run(s, undefined, SQL.SESSION, key))[0]),
    findToken: async (key, s) => grant((await run(s, undefined, SQL.CLIENT, key))[0]),
    inspectToken: async (key, s) => {
      const row = (await run(s, undefined, SQL.INSPECT_TOKEN, key))[0];
      if (!row || typeof row.id !== "string") return undefined;
      const adapter = adapterOf(row.adapter);
      return {
        id: String(row.id),
        workspaceId: String(row.workspace_id),
        name: String(row.name),
        ...(adapter === undefined ? {} : { adapter }),
        revokedAt: optionalDate(row.revoked_at),
        expiresAt: date(row.expires_at),
      };
    },
    inspectAccessToken: async (key, s) => {
      const row = (
        await run(s, undefined, INSPECT_ACCESS, key)
      )[0];
      if (!row || typeof row.grant_id !== "string") return undefined;
      return {
        grantId: String(row.grant_id),
        workspaceId: String(row.workspace_id),
        clientId: String(row.client_id),
        clientName: String(row.client_name),
        revoked: row.revoked_at !== null || row.grant_revoked_at !== null,
        expiresAt: date(row.expires_at),
      };
    },
    async issueToken(key, d, s) {
      const issued = id(
        (await run(s, publishChange(publish, tokensChanged, d.workspaceId, {}), SQL.ISSUE, key, ...bind(d)))[0],
      );
      if (!issued) throw new Error("Auth token missing after issuance");
      return issued;
    },
    listTokens: async (ws, s) => (await run(s, undefined, SQL.LIST, ws)).map(token),
    revokeToken: async (ws, token, s) =>
      Boolean((await run(s, publishChange(publish, tokensChanged, ws, {}), SQL.REVOKE, ws, token)).length),
    pendingPairing: pendingPairing(run),
    ...pairingStore(run, publish),
    ...createOAuthStore(db),
  };
}
async function migratePairSnapshot(db: Storage) {
  await db.migrate(
    "auth.storage.004",
    "fbcf5e72abbd9bfdc3f66d47ec9f8479943db53c594c50cd1597949ee52ffeb7",
    async (tx) => {
      await tx.query(SQL.PAIR_SNAPSHOT_DDL);
    },
  );
}
export function createPostgresAuthStorage(live = false): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "auth-storage-postgres",
      requires: live ? [storage, platformEvents] : [storage],
      provides: [
        live ? { ...authStore, extensions: [pairingRequested, pairingResolved, tokensChanged, tokenRejected] } : authStore,
      ],
    },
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
      await migratePairSnapshot(db);
      ctx.provide(authStore, store(db, live ? ctx.get(platformEvents) : undefined));
    },
  };
}
