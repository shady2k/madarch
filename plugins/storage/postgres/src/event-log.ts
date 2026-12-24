import type { Audit } from "@madarch/contract-audit";
import type { Storage, StorageTransaction } from "@madarch/contract-storage";
type EventLog = NonNullable<Storage["eventLog"]>;
const INS =
  "INSERT INTO madarch_events (id,workspace_id,topic,entity_type,entity_id,actor,summary,payload,occurred_at,audit) SELECT t.id,t.ws,t.topic,t.et,t.eid,t.actor,t.summary,t.payload::jsonb,t.at::timestamptz,t.audit::jsonb FROM unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[],$10::text[]) AS t(id,ws,topic,et,eid,actor,summary,payload,at,audit) ON CONFLICT (workspace_id,id) DO NOTHING";
const SEL =
  "SELECT seq::text AS seq,id,workspace_id AS \"workspaceId\",topic,entity_type AS \"entityType\",entity_id AS \"entityId\",actor,summary,payload,audit,occurred_at AS \"occurredAt\" FROM madarch_events WHERE workspace_id=$1 AND ($2::text IS NULL OR topic=$2) AND ($3::text IS NULL OR entity_type=$3) AND ($4::text IS NULL OR entity_id=$4) AND ($5::text IS NULL OR topic ILIKE $5 ESCAPE '\\' OR COALESCE(summary,'') ILIKE $5 ESCAPE '\\' OR COALESCE(entity_type,'') ILIKE $5 ESCAPE '\\' OR COALESCE(entity_id,'') ILIKE $5 ESCAPE '\\') AND ($6::timestamptz IS NULL OR occurred_at>=$6) AND ($7::bigint IS NULL OR seq<$7) AND ($8::text IS NULL OR id=$8) ORDER BY madarch_events.seq DESC LIMIT $9";
export const eventLogSchema =
  "CREATE TABLE IF NOT EXISTS madarch_events (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, id text NOT NULL, workspace_id text NOT NULL, topic text NOT NULL, entity_type text, entity_id text, actor text, summary text, payload jsonb NOT NULL DEFAULT '{}'::jsonb, occurred_at timestamptz NOT NULL DEFAULT now(), UNIQUE (workspace_id, id)); CREATE INDEX IF NOT EXISTS madarch_events_ws_seq ON madarch_events (workspace_id, seq DESC); CREATE INDEX IF NOT EXISTS madarch_events_ws_topic ON madarch_events (workspace_id, topic, seq DESC); CREATE INDEX IF NOT EXISTS madarch_events_ws_entity ON madarch_events (workspace_id, entity_type, entity_id, seq DESC)";
export const eventAuditMigration = "ALTER TABLE madarch_events ADD COLUMN audit jsonb";
type EvIn = Parameters<EventLog["append"]>[1][number];
type EvOut = Awaited<ReturnType<EventLog["list"]>>["items"][number];
const COLS = "id,workspaceId,topic,entityType,entityId,actor,summary,payload,occurredAt,audit".split(
  ",",
) as (keyof EvIn)[];
const batch = (es: readonly EvIn[]) =>
  COLS.map((f) =>
    es.map((e) =>
      f === "payload"
        ? JSON.stringify(e.payload ?? {})
        : f === "audit"
          ? e.audit
            ? JSON.stringify(e.audit)
            : null
          : (e[f] ?? null),
    ),
  );
const asTimestamp = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value));
const toRow = (r: Readonly<Record<string, unknown>>): EvOut => {
  const { id, workspaceId, topic, payload, occurredAt, audit } = r;
  if (typeof id !== "string" || typeof workspaceId !== "string" || typeof topic !== "string")
    throw new TypeError("Invalid PostgreSQL event row");
  const optional = Object.fromEntries(
    ["entityType", "entityId", "actor", "summary"]
      .filter((key) => typeof r[key] === "string")
      .map((key) => [key, r[key]]),
  );
  return {
    ...optional,
    id,
    workspaceId,
    topic,
    payload,
    ...(audit && typeof audit === "object" ? { audit: audit as Audit } : {}),
    seq: Number(r.seq),
    occurredAt: asTimestamp(occurredAt),
  };
};
const s = (v?: string) => (v ? v : null);
const like = (v?: string) => (v?.trim() ? `%${v.trim().replace(/[\\%_]/g, "\\$&")}%` : null);
function params(q: Parameters<EventLog["list"]>[0], lim: number) {
  if (q.cursor !== undefined && (!/^\d{1,19}$/.test(q.cursor) || BigInt(q.cursor) > 9223372036854775807n))
    throw new Error("Invalid cursor");
  if (q.since !== undefined && !Number.isFinite(Date.parse(q.since))) throw new Error("Invalid since");
  return [
    q.workspaceId,
    s(q.topic),
    s(q.entityType),
    s(q.entityId),
    like(q.search),
    s(q.since),
    s(q.cursor),
    s(q.id),
    lim + 1,
  ];
}
type TxSvc = Pick<Storage, "transaction">;
export const createEventLog = (
  svc: TxSvc,
  resolve: (handle: symbol) => StorageTransaction,
  initialize: () => Promise<void>,
): EventLog => ({
  initialize,
  async append(handle, es, sig) {
    const tx = handle === undefined ? undefined : resolve(handle);
    if (!es.length) return;
    if (tx) return void (await tx.query(INS, batch(es)));
    const r = await svc.transaction(sig ?? new AbortController().signal, (t) => t.query(INS, batch(es)));
    if (r.outcome !== "committed") throw r.cause instanceof Error ? r.cause : new Error("Event append failed");
  },
  async list(q, sig) {
    const lim = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
    const r = await svc.transaction(sig ?? new AbortController().signal, (t) => t.query(SEL, params(q, lim)));
    if (r.outcome !== "committed") throw r.cause instanceof Error ? r.cause : new Error("Event list failed");
    const items = r.value.rows.slice(0, lim).map(toRow);
    const last = r.value.rows[lim - 1];
    return r.value.rows.length > lim && last ? { items, cursor: String(last.seq) } : { items };
  },
});
