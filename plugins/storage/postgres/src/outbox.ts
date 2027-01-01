import type { SqlRow } from "./client.ts";
import type { Pool, QueryResult } from "pg";
import type { OutboxEntry, Storage, StorageTransaction } from "@madarch/contract-storage";

export const outboxSchema = `CREATE TABLE IF NOT EXISTS madarch_outbox (
  key text PRIMARY KEY,
  payload text,
  pending_id bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX IF NOT EXISTS madarch_outbox_pending ON madarch_outbox (pending_id) WHERE payload IS NOT NULL`;

export const outboxDeliveredMigration = `ALTER TABLE madarch_outbox ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
UPDATE madarch_outbox SET delivered_at = now() WHERE payload IS NULL AND delivered_at IS NULL;
CREATE INDEX IF NOT EXISTS madarch_outbox_delivered ON madarch_outbox (delivered_at) WHERE payload IS NULL AND delivered_at IS NOT NULL`;

export const outboxCoalesceMigration = `ALTER TABLE madarch_outbox ADD COLUMN IF NOT EXISTS coalesce boolean NOT NULL DEFAULT false`;

const PRUNE_IDLE_INTERVAL_MS = 60_000;

export const OUTBOX_PRUNE_SQL = `DELETE FROM madarch_outbox WHERE key IN (
  SELECT key FROM madarch_outbox
  WHERE payload IS NULL AND delivered_at IS NOT NULL AND delivered_at < now() - interval '1 day'
  LIMIT 1000
)`;

function dedupeEntries(entries: readonly OutboxEntry[]): OutboxEntry[] {
  const byKey = new Map<string, OutboxEntry>();
  for (const entry of entries) {
    const existing = byKey.get(entry.key);
    if (!existing || (existing.coalesce && entry.coalesce)) {
      byKey.set(entry.key, entry);
    }
  }
  return [...byKey.values()];
}

async function relayBatch(
  tx: StorageTransaction,
  deliver: Parameters<Storage["outbox"]["relay"]>[1],
  shouldPruneIdle: () => boolean,
  markPruned: () => void,
): Promise<number> {
  const { rows } = await tx.query(
    "SELECT key, payload FROM madarch_outbox WHERE payload IS NOT NULL ORDER BY pending_id LIMIT 100 FOR UPDATE SKIP LOCKED",
  );
  if (!rows.length) {
    if (shouldPruneIdle()) {
      markPruned();
      await tx.query(OUTBOX_PRUNE_SQL);
    }
    return 0;
  }
  await deliver(
    rows.map(({ payload }) => {
      if (typeof payload !== "string") throw new Error("Invalid outbox payload");
      return payload;
    }),
  );
  const keys = rows.map(({ key }) => key);
  await tx.query("DELETE FROM madarch_outbox WHERE key = ANY($1::text[]) AND coalesce", [keys]);
  await tx.query(
    "UPDATE madarch_outbox SET payload = NULL, delivered_at = now() WHERE key = ANY($1::text[]) AND NOT coalesce",
    [keys],
  );
  markPruned();
  await tx.query(OUTBOX_PRUNE_SQL);
  return rows.length;
}

export function createOutbox(
  pool: Pool,
  resolve: (handle: symbol) => StorageTransaction,
  initialize: () => Promise<void>,
): Storage["outbox"] {
  let lastPruneAt = 0;
  const shouldPruneIdle = () => Date.now() - lastPruneAt >= PRUNE_IDLE_INTERVAL_MS;
  const markPruned = () => {
    lastPruneAt = Date.now();
  };
  return {
    initialize,
    async execute(statement, params) {
      // pg returns a result per statement for batches, including the broker advisory lock.
      type Result = QueryResult<SqlRow>;
      const result = (await pool.query<SqlRow>(statement, params && [...params])) as Result | Result[];
      return { rows: Array.isArray(result) ? result.flatMap(({ rows }) => rows) : result.rows };
    },
    async stage(transaction, entries) {
      const tx = resolve(transaction);
      if (!entries.length) return;
      const deduped = dedupeEntries(entries);
      await tx.query(
        `INSERT INTO madarch_outbox (key, payload, coalesce)
         SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[])
         ON CONFLICT (key) DO UPDATE
           SET payload = EXCLUDED.payload
           WHERE madarch_outbox.coalesce AND EXCLUDED.coalesce`,
        [
          deduped.map((entry) => entry.key),
          deduped.map((entry) => entry.payload),
          deduped.map((entry) => Boolean(entry.coalesce)),
        ],
      );
    },
    async relay(transaction, deliver) {
      return relayBatch(resolve(transaction), deliver, shouldPruneIdle, markPruned);
    },
  };
}

export async function runActive<T>(
  active: Map<symbol, StorageTransaction>,
  tx: StorageTransaction,
  work: (tx: StorageTransaction, handle: symbol) => Promise<T>,
): Promise<T> {
  const handle = Symbol();
  active.set(handle, tx);
  try {
    return await work(tx, handle);
  } finally {
    active.delete(handle);
  }
}
