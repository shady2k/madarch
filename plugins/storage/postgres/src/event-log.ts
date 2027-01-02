import {
  errorEventResults,
  eventDefinitions,
  legacyReceiptSummary,
  projectEventPresentation,
} from "@madarch/contract-event-log";
import type { Audit } from "@madarch/contract-audit";
import type { Storage, StorageTransaction } from "@madarch/contract-storage";
type EventSqlRow = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];
type EventLog = NonNullable<Storage["eventLog"]>;
const INS =
  "INSERT INTO madarch_events (id,workspace_id,topic,entity_type,entity_id,actor,summary,payload,occurred_at,audit,purpose,group_id,is_primary) SELECT t.id,t.ws,t.topic,t.et,t.eid,t.actor,t.summary,t.payload::jsonb,t.at::timestamptz,t.audit::jsonb,t.purpose,t.gid,t.prim FROM unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[],$10::text[],$11::text[],$12::text[],$13::boolean[]) AS t(id,ws,topic,et,eid,actor,summary,payload,at,audit,purpose,gid,prim) ON CONFLICT (workspace_id,id) DO NOTHING";
const SEL_HEAD = `
  SELECT e.seq::text AS seq, e.id, e.workspace_id AS "workspaceId", e.topic,
         e.entity_type AS "entityType", e.entity_id AS "entityId", e.actor, e.summary,
         e.payload, e.audit, e.purpose, e.group_id AS "groupId", e.is_primary AS "primary",
         progress.value AS progress, e.occurred_at AS "occurredAt"`;
// Only immutable contract vocabulary is interpolated. All query inputs are parameters.
const sqlText = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const mapCases = (values: Readonly<Record<string, string | undefined>>) =>
  Object.entries(values)
    .map(([key, value]) => `WHEN ${sqlText(key)} THEN ${sqlText(value ?? "unknown")}`)
    .join(" ");
const casesByTopic = (field: "operation" | "result", alias = "e") =>
  Object.entries(eventDefinitions)
    .map(([topic, def]) => {
      const fallback = sqlText(def[field]);
      let value = fallback;
      if (field === "operation" && def.family === "operation") {
        value = `CASE WHEN ${alias}.payload->>'mode' IN ('read', 'write') THEN ${alias}.payload->>'mode' ELSE ${fallback} END`;
      }
      if (field === "result" && def.field && def.results) {
        const raw = `NULLIF(${alias}.payload->>${sqlText(def.field)}, '')`;
        const key =
          def.family === "operation"
            ? `COALESCE(${raw}, lower((regexp_match(btrim(${alias}.summary), ${sqlText(legacyReceiptSummary)}))[2]))`
            : raw;
        value = `CASE ${key} ${mapCases(def.results)} ELSE ${fallback} END`;
      }
      return `WHEN ${sqlText(topic)} THEN ${value}`;
    })
    .join("\n");
const errors = errorEventResults.map(sqlText).join(", ");
const stateStatusLateral = (alias = "e", out = "state") => `
  CROSS JOIN LATERAL (
    SELECT CASE ${alias}.topic ${casesByTopic("operation", alias)} ELSE 'unknown' END AS operation,
           CASE ${alias}.topic ${casesByTopic("result", alias)} ELSE 'unknown' END AS result,
           (${alias}.topic = 'operation.receipt' AND COALESCE(NULLIF(${alias}.payload->>'operation', ''),
              (regexp_match(btrim(${alias}.summary), ${sqlText(legacyReceiptSummary)}))[1], '') = 'graph.write') AS graph_write,
           COALESCE(${alias}.purpose = 'system-initialization', FALSE) AS initialization
  ) ${out}`;
const STATE_STATUS_LATERAL = stateStatusLateral("e", "state");
const progressLateral = (alias = "e", out = "progress") => `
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
        WHERE ${alias}.topic = 'operation.receipt' AND ${alias}.payload->>'operation' = 'fill.run'
          AND chunk.workspace_id = ${alias}.workspace_id AND chunk.topic = 'fill.chunk.completed'
          AND chunk.audit#>>'{causedBy,eventId}' = ${alias}.id
          AND ($10::timestamptz IS NULL OR chunk.occurred_at <= $10)
        UNION ALL
        SELECT chunk.entity_id, chunk.payload, chunk.seq
        FROM madarch_events chunk
        WHERE $14 = 'changes' AND ${alias}.topic = 'fill.chunk.completed'
          AND chunk.workspace_id = ${alias}.workspace_id AND chunk.topic = 'fill.chunk.completed'
          AND chunk.entity_id = ${alias}.entity_id AND chunk.seq <= ${alias}.seq
          AND ($10::timestamptz IS NULL OR chunk.occurred_at <= $10)
      ) chunk
      WHERE jsonb_typeof(chunk.payload->'processed') = 'number'
        AND jsonb_typeof(chunk.payload->'total') = 'number'
      ORDER BY NULLIF(chunk.payload->>'producerId', ''), chunk.entity_id, chunk.seq DESC
    ) latest
    HAVING count(*) > 0
  ) ${out} ON TRUE`;
const PROGRESS_LATERAL = progressLateral("e", "progress");
const categoryFilter = (withProgress: boolean, a = "e", st = "state", pr = "progress") => `
    AND CASE $14::text
      WHEN 'runs' THEN COALESCE(${a}.audit->>'runId', ${a}.payload->>'runId'${withProgress ? `, ${pr}.value->>'runId'` : ""}) IS NOT NULL
      WHEN 'errors' THEN ${st}.result IN (${errors})
      WHEN 'technical' THEN ${st}.operation = 'read' OR ${st}.graph_write OR ${a}.topic = 'fill.chunk.completed'
        OR (${a}.topic = 'operation.receipt' AND ${a}.audit->>'via' = 'system')
        OR ${st}.initialization
      WHEN 'changes' THEN
        ${st}.operation <> 'read' AND NOT ${st}.graph_write
        AND (NOT ${st}.initialization OR ${st}.result IN (${errors}))
        AND ((${a}.topic <> 'operation.receipt'
          OR ${a}.audit->>'via' IS DISTINCT FROM 'system')
          OR ${st}.result IN (${errors}))
        AND (${a}.topic <> 'fill.chunk.completed' OR (NOT EXISTS (
          SELECT 1 FROM madarch_events receipt
          WHERE receipt.workspace_id = ${a}.workspace_id AND receipt.id = ${a}.audit#>>'{causedBy,eventId}'
            AND receipt.topic = 'operation.receipt' AND receipt.payload->>'operation' = 'fill.run'
            AND ($10::timestamptz IS NULL OR receipt.occurred_at <= $10)
        ) AND NOT EXISTS (
          SELECT 1 FROM madarch_events newer
          WHERE newer.workspace_id = ${a}.workspace_id AND newer.topic = 'fill.chunk.completed'
            AND newer.entity_id = ${a}.entity_id AND newer.seq > ${a}.seq
            AND ($10::timestamptz IS NULL OR newer.occurred_at <= $10)
        )))
      ELSE TRUE
    END`;
const matchPredicates = (withProgress: boolean, a = "e", st = "state", pr = "progress") => `
    ($2::text IS NULL OR ${a}.topic = $2)
    AND ($3::text IS NULL OR ${a}.entity_type = $3)
    AND ($4::text IS NULL OR ${a}.entity_id = $4)
    AND ($5::text IS NULL OR concat_ws(' ', ${a}.topic, ${a}.summary, ${a}.entity_type, ${a}.entity_id,
          ${a}.id, ${a}.actor, ${a}.audit#>>'{actor,name}', ${a}.audit#>>'{actor,id}', ${a}.audit->>'via',
          (SELECT string_agg(v #>> '{}', ' ') FROM jsonb_path_query(${a}.payload,
            '$.** ? (@.type() == "string" || @.type() == "number" || @.type() == "boolean")') AS v)) ILIKE $5 ESCAPE '\\')
    AND ($6::timestamptz IS NULL OR ${a}.occurred_at >= $6)
    AND ($8::text IS NULL OR ${a}.id = $8)
    AND ($10::timestamptz IS NULL OR ${a}.occurred_at <= $10)
    AND ($11::text IS NULL OR $11 IN (${a}.actor, ${a}.audit#>>'{actor,id}', ${a}.audit#>>'{actor,name}'))
    AND ($12::text IS NULL OR ${a}.audit->>'via' = $12)
    AND ($13::text IS NULL OR ${st}.result = $13)
    AND ($17::text IS NULL OR ${st}.operation = $17)
    AND ($15::text IS NULL OR $15 IN (${a}.entity_id, ${a}.audit->>'runId', ${a}.payload->>'runId'${withProgress ? `, ${pr}.value->>'runId'` : ""}))
    AND ($16::text IS NULL OR (${a}.created_xid IS NOT NULL
      AND ${a}.created_xid >= pg_snapshot_xmin($16::text::pg_snapshot)
      AND NOT pg_visible_in_snapshot(${a}.created_xid, $16::text::pg_snapshot)))${categoryFilter(withProgress, a, st, pr)}`;
const selWhere = (withProgress: boolean) => `
  WHERE e.workspace_id = $1
    AND ($7::bigint IS NULL OR e.seq < $7)
    AND ${matchPredicates(withProgress)}`;
const selGroupedWhere = (withProgress: boolean) => `
  WHERE e.workspace_id = $1
    AND ($7::bigint IS NULL OR e.seq < $7)
    AND ($10::timestamptz IS NULL OR e.occurred_at <= $10)
    AND (
      (e.group_id IS NULL AND ${matchPredicates(withProgress)})
      OR (e.group_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM madarch_events other
          WHERE other.workspace_id = e.workspace_id
            AND other.group_id = e.group_id
            AND other.id <> e.id
            AND ($10::timestamptz IS NULL OR other.occurred_at <= $10)
            AND (other.is_primary > e.is_primary OR (other.is_primary = e.is_primary AND other.seq > e.seq))
        )
        AND EXISTS (
          SELECT 1 FROM madarch_events m${stateStatusLateral("m", "m_state")}${withProgress ? progressLateral("m", "m_progress") : ""}
          WHERE m.workspace_id = e.workspace_id
            AND m.group_id = e.group_id
            AND ${matchPredicates(withProgress, "m", "m_state", "m_progress")}
        ))
    )`;
const SEL = `${SEL_HEAD}
  FROM madarch_events e${STATE_STATUS_LATERAL}${PROGRESS_LATERAL}${selWhere(true)}
  ORDER BY e.seq DESC LIMIT $9`;
const SEL_GROUPED = `${SEL_HEAD}
  FROM madarch_events e${STATE_STATUS_LATERAL}${PROGRESS_LATERAL}${selGroupedWhere(true)}
  ORDER BY e.seq DESC LIMIT $9`;
const SEL_GROUP_MEMBERS = `
  SELECT e.seq::text AS seq, e.id, e.workspace_id AS "workspaceId", e.topic,
         e.entity_type AS "entityType", e.entity_id AS "entityId", e.actor, e.summary,
         e.payload, e.audit, e.purpose, e.group_id AS "groupId", e.is_primary AS "primary",
         NULL::jsonb AS progress, e.occurred_at AS "occurredAt"
  FROM madarch_events e
  WHERE e.workspace_id = $1
    AND e.group_id = ANY($2::text[])
    AND ($3::timestamptz IS NULL OR e.occurred_at <= $3)
  ORDER BY e.seq ASC`;
const SEL_COUNT = `SELECT count(*)::int AS "totalCount"
  FROM madarch_events e${STATE_STATUS_LATERAL}${selWhere(false)}
    AND $9::int >= 0`;
const SEL_GROUPED_COUNT = `SELECT count(*)::int AS "totalCount"
  FROM madarch_events e${STATE_STATUS_LATERAL}${selGroupedWhere(false)}
    AND $9::int >= 0`;
const SEL_GROUPED_COUNT_PROGRESS = `SELECT count(*)::int AS "totalCount"
  FROM madarch_events e${STATE_STATUS_LATERAL}${PROGRESS_LATERAL}${selGroupedWhere(true)}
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
// Historical receipts identify the initializer. Its nested writes carry that receipt as their cause.
// The old direct query writer used qdef-<uuid>:<owner>[:default]:<index> at startup.
export const eventGroupMigration = `
  ALTER TABLE madarch_events ADD COLUMN IF NOT EXISTS group_id text;
  ALTER TABLE madarch_events ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS madarch_events_ws_group
    ON madarch_events (workspace_id, group_id, seq DESC)
    WHERE group_id IS NOT NULL
`;
export const eventPurposeMigration = `
  ALTER TABLE madarch_events ADD COLUMN purpose text;
  UPDATE madarch_events SET purpose = 'system-initialization'
  WHERE topic = 'operation.receipt'
    AND COALESCE(payload->>'operation', split_part(summary, ' (', 1))
      IN ('data-query.ensure-defaults', 'automation.rule.ensure-defaults');
  UPDATE madarch_events e SET purpose = 'system-initialization'
  WHERE purpose IS NULL AND (
    (e.topic IN ('entity.created', 'entity.updated') AND e.entity_type = 'data-query' AND e.audit->>'via' = 'system'
      AND e.id ~ '^qdef-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[^:]+(:default)?:[0-9]+$')
    OR (e.topic IN ('entity.created', 'entity.updated', 'operation.receipt')
      AND COALESCE(e.payload->>'mode', '') <> 'read'
      AND EXISTS (
        SELECT 1 FROM madarch_events parent
        WHERE parent.workspace_id = e.workspace_id AND parent.id = e.audit#>>'{causedBy,eventId}'
          AND parent.purpose = 'system-initialization'
      ))
  )
`;
type EvIn = Parameters<EventLog["append"]>[1][number];
type EvOut = Awaited<ReturnType<EventLog["list"]>>["items"][number];
const COLS =
  "id,workspaceId,topic,entityType,entityId,actor,summary,payload,occurredAt,audit,purpose,groupId,primary".split(
    ",",
  ) as (keyof EvIn)[];
function encodeEventCol(e: EvIn, f: keyof EvIn) {
  if (f === "payload") return JSON.stringify(e.payload ?? {});
  if (f === "audit") return e.audit ? JSON.stringify(e.audit) : null;
  if (f === "primary") return Boolean(e.primary);
  return e[f] ?? null;
}
const batch = (es: readonly EvIn[]) => COLS.map((f) => es.map((e) => encodeEventCol(e, f)));
const asTimestamp = (value: EventSqlRow[string]) => (value instanceof Date ? value.toISOString() : String(value));
const readPurpose = (value: unknown): Pick<EvOut, "purpose"> =>
  value === "system-initialization" ? { purpose: value } : {};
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
    ...readPurpose(r.purpose),
    ...(typeof r.groupId === "string" && r.groupId ? { groupId: r.groupId } : {}),
    ...(r.primary === true ? { primary: true } : {}),
    presentation: projectEventPresentation({ topic, payload, ...optional }),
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
    s(q.operation),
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
const shouldGroup = (q: Parameters<EventLog["list"]>[0]) => q.category === "changes" && !q.id;
function attachGroupMembers(items: readonly EvOut[], memberRows: readonly EventSqlRow[]): EvOut[] {
  if (!memberRows.length) return [...items];
  const byGroup = new Map<string, EvOut[]>();
  for (const raw of memberRows) {
    const member = toRow(raw);
    if (!member.groupId) continue;
    const list = byGroup.get(member.groupId) ?? [];
    list.push(member);
    byGroup.set(member.groupId, list);
  }
  return items.map((item) => {
    if (!item.groupId) return item;
    const members = (byGroup.get(item.groupId) ?? []).filter((m) => m.id !== item.id);
    return members.length ? { ...item, groupEvents: members } : item;
  });
}
function formatListPage(
  q: Parameters<EventLog["list"]>[0],
  rows: readonly EventSqlRow[],
  lim: number,
  snapshot?: string,
  totalCount?: number,
  memberRows: readonly EventSqlRow[] = [],
) {
  const items = attachGroupMembers(rows.slice(0, lim).map(toRow), memberRows);
  const last = rows[lim - 1];
  const total = pageTotal(q, rows, totalCount);
  return {
    items,
    ...(rows.length > lim && last ? { cursor: String(last.seq) } : {}),
    ...(total === undefined ? {} : { total }),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}
async function queryGroupMembers(
  t: StorageTransaction,
  q: Parameters<EventLog["list"]>[0],
  rows: readonly EventSqlRow[],
  lim: number,
): Promise<readonly EventSqlRow[]> {
  if (!shouldGroup(q)) return [];
  const groupIds = [
    ...new Set(
      rows
        .slice(0, lim)
        .map((row) => (typeof row.groupId === "string" ? row.groupId : ""))
        .filter(Boolean),
    ),
  ];
  if (!groupIds.length) return [];
  const res = await t.query(SEL_GROUP_MEMBERS, [q.workspaceId, groupIds, s(q.until)]);
  return res.rows;
}
function countSql(q: Parameters<EventLog["list"]>[0]) {
  const needProgress = Boolean(q.runId) || q.category === "runs";
  if (shouldGroup(q)) return needProgress ? SEL_GROUPED_COUNT_PROGRESS : SEL_GROUPED_COUNT;
  return needProgress ? SEL_COUNT_PROGRESS : SEL_COUNT;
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
  const sql = countSql(q);
  const cnt = await t.query(sql, p);
  return Number(cnt.rows[0]?.totalCount ?? rowCount);
}
type TxSvc = Pick<Storage, "transaction">;
type AppendNotify = (handle: symbol, entries: readonly EvIn[]) => Promise<void>;
async function listEventsPage(svc: TxSvc, q: Parameters<EventLog["list"]>[0], sig?: AbortSignal) {
  const lim = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
  const p = params(q, lim);
  const r = await svc.transaction(sig ?? new AbortController().signal, async (t) => {
    await t.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
    const snap = await t.query("SELECT pg_current_snapshot()::text AS snapshot", []);
    const rows = await t.query(shouldGroup(q) ? SEL_GROUPED : SEL, p);
    const memberRows = await queryGroupMembers(t, q, rows.rows, lim);
    const totalCount = await queryTotal(t, q, rows.rows.length, lim, p);
    const snapshot = snap.rows[0]?.snapshot;
    return { rows: rows.rows, memberRows, totalCount, snapshot: typeof snapshot === "string" ? snapshot : undefined };
  });
  if (r.outcome !== "committed") throw r.cause instanceof Error ? r.cause : new Error("Event list failed");
  return formatListPage(q, r.value.rows, lim, r.value.snapshot, r.value.totalCount, r.value.memberRows);
}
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
    return listEventsPage(svc, q, sig);
  },
});
