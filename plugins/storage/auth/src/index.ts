import { platformEvents, type JsonValue, type PlatformEvents } from "@madarch/contract-queue";
import {
  authStore,
  pairingRequested,
  pairingResolved,
  tokensChanged,
  requestRejected,
  tokenRejected,
  type AgentPairing,
  type AuthAction,
  type AuthGrant,
  type AuthStore,
  type Delegation,
} from "@madarch/contract-auth";
import { storage, type Storage, type StorageTransaction } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import { createOAuthStore } from "./oauth.ts";
import { OAUTH_DDL } from "./oauth-statements.ts";
import * as SQL from "./statements.ts";
import { INSPECT_ACCESS } from "./oauth-statements.ts";

type Row = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];
const date = (v: unknown) => (v as Date).toISOString();
const id = (row?: Row) => (typeof row?.id === "string" ? row.id : undefined);
const nullish = <T>(value: T | undefined) => (value === undefined ? null : value);
const trimmed = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const bind = (d: Delegation) => [d.principalId, d.workspaceId, d.name, d.actions, d.types, d.expiresAt ?? null];
const ACTIONS = new Set<AuthAction>(["read", "create", "update", "delete"]);
function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return list.length ? list : undefined;
}
function actionList(value: unknown): AuthAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is AuthAction => typeof item === "string" && ACTIONS.has(item as AuthAction));
  return list.length ? list : undefined;
}
function grantExtras(row?: Row) {
  const name = trimmed(row?.name);
  const actions = actionList(row?.actions);
  const types = stringList(row?.types);
  return { ...(name ? { name } : {}), ...(actions ? { actions } : {}), ...(types ? { types } : {}) };
}
const adapterOf = (v: unknown): "cli" | "mcp" | "oauth" | undefined =>
  v === "cli" || v === "mcp" || v === "oauth" ? v : undefined;
function grantIdentity(row: Row) {
  const adapter = adapterOf(row.adapter);
  const agentId = typeof row.agent_id === "string" ? row.agent_id : undefined;
  return {
    ...(agentId ? { agentId } : {}),
    ...(adapter === "cli" || adapter === "mcp" ? { adapter } : {}),
  };
}
const grant = (row?: Row): AuthGrant | undefined => {
  if (!row) return undefined;
  return {
    grantId: String(row.id),
    principalId: String(row.principal_id),
    workspaceId: (row.workspace_id as string | undefined) ?? null,
    actions: (row.actions as AuthGrant["actions"] | undefined) ?? [],
    types: (row.types as AuthGrant["types"] | undefined) ?? [],
    expiresAt: date(row.expires_at),
    ...grantExtras(row),
    ...grantIdentity(row),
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
  ...p: (string | readonly string[] | null)[]
) => Promise<readonly Row[]>;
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
function requestedPayload(code: string, adapter: "cli" | "mcp", row: Row | undefined, expiresAt: unknown) {
  return { code, adapter, expiresAt: date(expiresAt), ...grantExtras(row) };
}
function pairChange(publish: Publisher, agent: AgentPairing, requestCode: string | undefined) {
  return async (handle: symbol, rows: readonly Row[]) => {
    if (!agent.workspaceId || !requestCode) return;
    await publish(
      handle,
      pairingRequested,
      agent.workspaceId,
      requestedPayload(requestCode, agent.adapter, rows[0], rows[0]?.expires_at),
    );
  };
}
function agentPairArgs(code: string, claim: string, agent: AgentPairing, requestCode?: string) {
  const workspaceId = nullish(agent.workspaceId);
  return [
    code,
    claim,
    agent.adapter,
    nullish(agent.previous),
    nullish(agent.name),
    workspaceId,
    agent.workspaceId ? nullish(requestCode) : null,
    nullish(agent.actions),
    nullish(agent.types),
  ];
}
function createPairing(run: StoreRun, publish: Publisher): AuthStore["createPairing"] {
  return async (code, claim, s, agent, requestCode) => {
    const rows = agent
      ? await run(
          s,
          pairChange(publish, agent, requestCode),
          SQL.AGENT_PAIR,
          ...agentPairArgs(code, claim, agent, requestCode),
        )
      : await run(s, undefined, SQL.PAIR, code, claim);
    return date(rows[0]?.expires_at);
  };
}
function resolved(publish: Publisher, workspace: string | undefined, code: string | undefined, decision: string) {
  return code && !code.startsWith("pair.")
    ? publishChange(publish, pairingResolved, workspace, { code, decision })
    : undefined;
}
type Topic = Readonly<{ id: string; eventVersion: string }>;
type Publisher = (handle: symbol, topic: Topic, workspaceId: string, payload: JsonValue) => Promise<void>;
function publishChange(publish: Publisher, topic: Topic, workspaceId: string | undefined, payload: JsonValue) {
  return async (handle: symbol, rows: readonly Row[]) => {
    if (workspaceId && rows.length) await publish(handle, topic, workspaceId, payload);
  };
}

function parsedPending(row: Row | undefined) {
  if (!row) return undefined;
  const code = row.request_code;
  const adapter = adapterOf(row.adapter);
  if (typeof code !== "string" || (adapter !== "cli" && adapter !== "mcp")) return undefined;
  return { code, adapter, expiresAt: date(row.expires_at), ...grantExtras(row) };
}
function pendingPairing(run: StoreRun): NonNullable<AuthStore["pendingPairing"]> {
  return async (workspace, signal) => parsedPending((await run(signal, undefined, SQL.PAIR_PENDING, workspace))[0]);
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
function inspectStore(run: StoreRun): Pick<AuthStore, "inspectToken" | "inspectAccessToken"> {
  const tokenRow = (row: Row | undefined) => {
    if (!row || typeof row.id !== "string") return undefined;
    const adapter = adapterOf(row.adapter);
    return {
      id: row.id,
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      ...(adapter === undefined ? {} : { adapter }),
      revokedAt: optionalDate(row.revoked_at),
      expiresAt: date(row.expires_at),
    };
  };
  const accessRow = (row: Row | undefined) => {
    if (!row || typeof row.grant_id !== "string") return undefined;
    return {
      grantId: row.grant_id,
      workspaceId: String(row.workspace_id),
      clientId: String(row.client_id),
      clientName: String(row.client_name),
      revoked: row.revoked_at !== null || row.grant_revoked_at !== null,
      expiresAt: date(row.expires_at),
    };
  };
  return {
    inspectToken: async (key, s) => tokenRow((await run(s, undefined, SQL.INSPECT_TOKEN, key))[0]),
    inspectAccessToken: async (key, s) => accessRow((await run(s, undefined, INSPECT_ACCESS, key))[0]),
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
    ...inspectStore(run),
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
async function migrateAuth(db: Storage) {
  const statements: readonly (readonly [string, string, readonly string[]])[] = [
    ["auth.storage.001", "6802f53d43e07579aec5b7ec0531b96a18fb82dbc7302456e33b5d1d75fdac5c", SQL.DDL],
    ["auth.storage.002", "a9daad88ad962fc9a1398b30b01ca9743e550ae2a86643d40d9766a86616662e", OAUTH_DDL],
    ["auth.storage.003", "79df9699ecaa145f7a762f58f2cfc4235289f4ca9a9d575d55e41c1ff37945cc", SQL.AGENT_DDL],
  ];
  for (const [version, checksum, list] of statements) {
    await db.migrate(version, checksum, async (tx) => {
      for (const statement of list) await tx.query(statement);
    });
  }
}
export function createPostgresAuthStorage(live = false): Plugin {
  const setup: Plugin["setup"] = async (ctx) => {
    const db = ctx.get(storage);
    if (!db) throw new Error("Auth storage unavailable");
    await migrateAuth(db);
    await migratePairSnapshot(db);
    ctx.provide(authStore, store(db, live ? ctx.get(platformEvents) : undefined));
  };
  if (live) {
    return {
      manifest: {
        version: "0.1.0",
        id: "auth-storage-postgres",
        requires: [storage, platformEvents],
        provides: [
          {
            ...authStore,
            extensions: [pairingRequested, pairingResolved, tokensChanged, tokenRejected, requestRejected],
          },
        ],
      },
      setup,
    };
  }
  return {
    manifest: { version: "0.1.0", id: "auth-storage-postgres", requires: [storage], provides: [authStore] },
    setup,
  };
}
