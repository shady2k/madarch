import type { Audit } from "@madarch/contract-audit";
import type { Storage, StorageTransaction } from "@madarch/contract-storage";
type EventSqlRow = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];
type EventLog = NonNullable<Storage["eventLog"]>;
const INS =
  "INSERT INTO madarch_events (id,workspace_id,topic,entity_type,entity_id,actor,summary,payload,occurred_at,audit) SELECT t.id,t.ws,t.topic,t.et,t.eid,t.actor,t.summary,t.payload::jsonb,t.at::timestamptz,t.audit::jsonb FROM unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[],$10::text[]) AS t(id,ws,topic,et,eid,actor,summary,payload,at,audit) ON CONFLICT (workspace_id,id) DO NOTHING";
const SEL_HEAD = `
  SELECT e.seq::text AS seq, e.id, e.workspace_id AS "workspaceId", e.topic,
         e.entity_type AS "entityType", e.entity_id AS "entityId", e.actor, e.summary,
         e.payload, e.audit, progress.value AS progress, e.occurred_at AS "occurredAt"`;
const STATE_STATUS_LATERAL = `
  CROSS JOIN LATERAL (
    SELECT COALESCE(NULLIF(e.payload->>'outcome', ''),
      CASE WHEN e.topic = 'operation.receipt' THEN substring(lower(e.summary) FROM '[(]([a-z_]+)[)]$') END,
      CASE WHEN e.topic = 'fill.chunk.completed' OR e.topic ~ '[.](queued|started)$'
        THEN 'running' ELSE 'committed' END) AS outcome,
      (e.topic = 'operation.receipt' AND COALESCE(e.payload->>'mode', '') = 'read') AS reading,
      (e.topic = 'operation.receipt' AND COALESCE(NULLIF(e.payload->>'operation', ''),
        substring(e.summary FROM '^([a-zA-Z][a-zA-Z0-9_.-]*)[[:space:]]*[(][a-zA-Z_]+[)]$'), '') = 'graph.write')
        AS graph_write
  ) state
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN state.outcome IN ('failed', 'denied', 'rolled_back', 'error') THEN 'error'
      WHEN state.outcome IN ('committed', 'success', 'succeeded', 'completed') THEN 'success'
      ELSE 'in-progress'
    END AS result
  ) status`;
const PROGRESS_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object(
      'runId', max(latest.entity_id),
      'processed', sum((latest.payload->>'processed')::numeric),
      'total', sum((latest.payload->>'total')::numeric)
    ) AS value
    FROM (
      SELECT DISTINCT ON (NULLIF(chunk.payload->>'producerId', ''), chunk.entity_id) chunk.entity_id, chunk.payload
      FROM (
        SELECT chunk.entity_id, chunk.payload, chunk.seq
        FROM madarch_events chunk
        WHERE e.topic = 'operation.receipt' AND e.payload->>'operation' = 'fill.run'
          AND chunk.workspace_id = e.workspace_id AND chunk.topic = 'fill.chunk.completed'
          AND chunk.audit#>>'{causedBy,eventId}' = e.id
          AND ($10::timestamptz IS NULL OR chunk.occurred_at <= $10)
        UNION ALL
        SELECT chunk.entity_id, chunk.payload, chunk.seq
        FROM madarch_events chunk
        WHERE $14 = 'changes' AND e.topic = 'fill.chunk.completed'
          AND chunk.workspace_id = e.workspace_id AND chunk.topic = 'fill.chunk.completed'
          AND chunk.entity_id = e.entity_id AND chunk.seq <= e.seq
          AND ($10::timestamptz IS NULL OR chunk.occurred_at <= $10)
      ) chunk
      WHERE jsonb_typeof(chunk.payload->'processed') = 'number'
        AND jsonb_typeof(chunk.payload->'total') = 'number'
      ORDER BY NULLIF(chunk.payload->>'producerId', ''), chunk.entity_id, chunk.seq DESC
    ) latest
    HAVING count(*) > 0
  ) progress ON TRUE`;
const SYSTEM_DEFAULT_SQL =
  "((e.topic = 'operation.receipt' AND e.payload->>'operation' IN ('data-query.ensure-defaults', 'automation.rule.ensure-defaults')) OR (e.audit->>'via' = 'system' AND e.entity_type IN ('data-query', 'saved-view') AND e.topic IN ('entity.created', 'entity.updated')))";
const NOT_SYSTEM_DEFAULT_SQL =
  "(NOT ((e.topic = 'operation.receipt' AND COALESCE(e.payload->>'operation', '') IN ('data-query.ensure-defaults', 'automation.rule.ensure-defaults')) OR (e.audit->>'via' = 'system' AND COALESCE(e.entity_type, '') IN ('data-query', 'saved-view') AND e.topic IN ('entity.created', 'entity.updated'))) OR status.result = 'error')";
const selWhere = (withProgress: boolean) => `
  WHERE e.workspace_id = $1
    AND ($2::text IS NULL OR e.topic = $2)
    AND ($3::text IS NULL OR e.entity_type = $3)
    AND ($4::text IS NULL OR e.entity_id = $4)
    AND ($5::text IS NULL OR concat_ws(' ', e.topic, e.summary, e.entity_type, e.entity_id,
          e.id, e.actor, e.audit#>>'{actor,name}', e.audit#>>'{actor,id}', e.audit->>'via') ILIKE $5 ESCAPE '\\')
    AND ($6::timestamptz IS NULL OR e.occurred_at >= $6)
    AND ($7::bigint IS NULL OR e.seq < $7)
    AND ($8::text IS NULL OR e.id = $8)
    AND ($10::timestamptz IS NULL OR e.occurred_at <= $10)
    AND ($11::text IS NULL OR $11 IN (e.actor, e.audit#>>'{actor,id}', e.audit#>>'{actor,name}'))
    AND ($12::text IS NULL OR e.audit->>'via' = $12)
    AND ($13::text IS NULL OR status.result = $13)
    AND ($15::text IS NULL OR $15 IN (e.entity_id, e.audit->>'runId', e.payload->>'runId'${withProgress ? ", progress.value->>'runId'" : ""}))
    AND ($16::text IS NULL OR (e.created_xid IS NOT NULL
      AND e.created_xid >= pg_snapshot_xmin($16::text::pg_snapshot)
      AND NOT pg_visible_in_snapshot(e.created_xid, $16::text::pg_snapshot)))
    AND CASE $14::text
      WHEN 'runs' THEN COALESCE(e.audit->>'runId', e.payload->>'runId'${withProgress ? ", progress.value->>'runId'" : ""}) IS NOT NULL
      WHEN 'errors' THEN status.result = 'error'
      WHEN 'technical' THEN state.reading OR state.graph_write OR e.topic = 'fill.chunk.completed'
        OR (e.topic = 'operation.receipt' AND e.audit->>'via' = 'system') OR ${SYSTEM_DEFAULT_SQL}
      WHEN 'changes' THEN
        NOT state.reading AND NOT state.graph_write
        AND (e.topic <> 'operation.receipt' OR e.audit->>'via' IS DISTINCT FROM 'system' OR status.result = 'error')
        AND ${NOT_SYSTEM_DEFAULT_SQL}
        AND (e.topic <> 'fill.chunk.completed' OR (NOT EXISTS (
          SELECT 1 FROM madarch_events receipt
          WHERE receipt.workspace_id = e.workspace_id AND receipt.id = e.audit#>>'{causedBy,eventId}'
            AND receipt.topic = 'operation.receipt' AND receipt.payload->>'operation' = 'fill.run'
            AND ($10::timestamptz IS NULL OR receipt.occurred_at <= $10)
        ) AND NOT EXISTS (
          SELECT 1 FROM madarch_events newer
          WHERE newer.workspace_id = e.workspace_id AND newer.topic = 'fill.chunk.completed'
            AND newer.entity_id = e.entity_id AND newer.seq > e.seq
            AND ($10::timestamptz IS NULL OR newer.occurred_at <= $10)
        )))
      ELSE TRUE
    END`;
const SEL = `${SEL_HEAD}
  FROM madarch_events e${STATE_STATUS_LATERAL}${PROGRESS_LATERAL}${selWhere(true)}
  ORDER BY e.seq DESC LIMIT $9`;
const SEL_COUNT = `SELECT count(*)::int AS "totalCount"
  FROM madarch_events e${STATE_STATUS_LATERAL}${selWhere(false)}
    AND $9::int >= 0`;
const SEL_COUNT_PROGRESS = `SELECT count(*)::int AS "totalCount"
  FROM madarch_events e${STATE_STATUS_LATERAL}${PROGRESS_LATERAL}${selWhere(true)}
    AND $9::int >= 0`;
export const eventLogSchema =
  "CREATE TABLE IF NOT EXISTS madarch_events (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, created_xid xid8 DEFAULT pg_current_xact_id(), id text NOT NULL, workspace_id text NOT NULL, topic text NOT NULL, entity_type text, entity_id text, actor text, summary text, payload jsonb NOT NULL DEFAULT '{}'::jsonb, occurred_at timestamptz NOT NULL DEFAULT now(), UNIQUE (workspace_id, id)); CREATE INDEX IF NOT EXISTS madarch_events_ws_seq ON madarch_events (workspace_id, seq DESC); CREATE INDEX IF NOT EXISTS madarch_events_ws_topic ON madarch_events (workspace_id, topic, seq DESC); CREATE INDEX IF NOT EXISTS madarch_events_ws_entity ON madarch_events (workspace_id, entity_type, entity_id, seq DESC)";
export const eventAuditMigration = "ALTER TABLE madarch_events ADD COLUMN audit jsonb";
// Metadata-only upgrade: historical rows stay NULL (visible in every issued snapshot) and are not rewritten.
export const eventSnapshotMigration = `
  ALTER TABLE madarch_events ADD COLUMN IF NOT EXISTS created_xid xid8;
  ALTER TABLE madarch_events ALTER COLUMN created_xid SET DEFAULT pg_current_xact_id()
`;
export const fillProgressIndexes = `
  CREATE INDEX IF NOT EXISTS madarch_events_fill_run
    ON madarch_events (workspace_id, entity_id, seq DESC) WHERE topic = 'fill.chunk.completed';
  CREATE INDEX IF NOT EXISTS madarch_events_fill_cause
    ON madarch_events (workspace_id, (audit#>>'{causedBy,eventId}')) WHERE topic = 'fill.chunk.completed'
`;
export const fillReceiptIndex = `
  CREATE INDEX IF NOT EXISTS madarch_events_fill_receipt
    ON madarch_events (workspace_id, id) WHERE topic = 'operation.receipt' AND payload->>'operation' = 'fill.run'
`;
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
const asTimestamp = (value: EventSqlRow[string]) => (value instanceof Date ? value.toISOString() : String(value));
const toRow = (r: EventSqlRow): EvOut => {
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
    ...(r.progress && typeof r.progress === "object" ? { progress: r.progress } : {}),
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
  if (q.afterSnapshot !== undefined && !/^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(q.afterSnapshot))
    throw new Error("Invalid snapshot");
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
    s(q.until),
    s(q.actor),
    s(q.via),
    s(q.outcome),
    s(q.category),
    s(q.runId),
    s(q.afterSnapshot),
  ];
}
function pageTotal(
  q: Parameters<EventLog["list"]>[0],
  rows: readonly EventSqlRow[],
  totalCount?: number,
): number | undefined {
  if (q.cursor !== undefined || q.afterSnapshot !== undefined) return undefined;
  return totalCount ?? (rows.length > 0 ? Number(rows[0]?.totalCount ?? rows.length) : 0);
}
function formatListPage(
  q: Parameters<EventLog["list"]>[0],
  rows: readonly EventSqlRow[],
  lim: number,
  snapshot?: string,
  totalCount?: number,
) {
  const items = rows.slice(0, lim).map(toRow);
  const last = rows[lim - 1];
  const total = pageTotal(q, rows, totalCount);
  return {
    items,
    ...(rows.length > lim && last ? { cursor: String(last.seq) } : {}),
    ...(total === undefined ? {} : { total }),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}
async function queryTotal(
  t: StorageTransaction,
  q: Parameters<EventLog["list"]>[0],
  rowCount: number,
  lim: number,
  p: ReturnType<typeof params>,
): Promise<number | undefined> {
  if (q.cursor !== undefined || q.afterSnapshot !== undefined) return undefined;
  if (rowCount <= lim) return rowCount;
  await t.query("SET LOCAL jit = off", []);
  const needProgress = Boolean(q.runId) || q.category === "runs";
  const cnt = await t.query(needProgress ? SEL_COUNT_PROGRESS : SEL_COUNT, p);
  return Number(cnt.rows[0]?.totalCount ?? rowCount);
}
type TxSvc = Pick<Storage, "transaction">;
type AppendNotify = (handle: symbol, entries: readonly EvIn[]) => Promise<void>;
export const createEventLog = (
  svc: TxSvc,
  resolve: (handle: symbol) => StorageTransaction,
  initialize: () => Promise<void>,
  notify?: AppendNotify,
): EventLog => ({
  initialize,
  async append(handle, es, sig) {
    if (handle !== undefined) {
      const tx = resolve(handle);
      if (!es.length) return;
      await tx.query(INS, batch(es));
      if (notify) await notify(handle, es);
      return;
    }
    if (!es.length) return;
    const r = await svc.transaction(sig ?? new AbortController().signal, async (t, h) => {
      await t.query(INS, batch(es));
      if (notify) await notify(h, es);
    });
    if (r.outcome !== "committed") throw r.cause instanceof Error ? r.cause : new Error("Event append failed");
  },
  async list(q, sig) {
    const lim = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
    const p = params(q, lim);
    const r = await svc.transaction(sig ?? new AbortController().signal, async (t) => {
      await t.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const snap = await t.query("SELECT pg_current_snapshot()::text AS snapshot", []);
      const rows = await t.query(SEL, p);
      const totalCount = await queryTotal(t, q, rows.rows.length, lim, p);
      const snapshot = snap.rows[0]?.snapshot;
      return { rows: rows.rows, totalCount, snapshot: typeof snapshot === "string" ? snapshot : undefined };
    });
    if (r.outcome !== "committed") throw r.cause instanceof Error ? r.cause : new Error("Event list failed");
    return formatListPage(q, r.value.rows, lim, r.value.snapshot, r.value.totalCount);
  },
});
