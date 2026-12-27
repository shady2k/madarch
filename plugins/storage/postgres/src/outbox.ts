import type { Pool } from "pg";
import type { OutboxEntry, Storage, StorageTransaction } from "@madarch/contract-storage";

export const outboxSchema = `CREATE TABLE IF NOT EXISTS madarch_outbox (
  key text PRIMARY KEY,
  payload text,
  pending_id bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX IF NOT EXISTS madarch_outbox_pending ON madarch_outbox (pending_id) WHERE payload IS NOT NULL`;

export function createOutbox(
  pool: Pool,
  resolve: (handle: symbol) => StorageTransaction,
  initialize: () => Promise<void>,
): Storage["outbox"] {
  return {
    initialize,
    async execute(statement, params) {
      const result = await pool.query<Record<string, unknown>>(statement, params && [...params]);
      return { rows: Array.isArray(result) ? [] : result.rows };
    },
    async stage(transaction, entries) {
      const tx = resolve(transaction);
      if (!entries.length) return;
      const unique = [...new Map(entries.map((entry) => [entry.key, entry])).values()];
      const batches: OutboxEntry[] = [];
      for (let offset = 0; offset < unique.length; ) {
        const chunk: OutboxEntry[] = [];
        let bytes = 2;
        while (offset < unique.length && chunk.length < 64) {
          const candidate = unique[offset];
          const nextBytes = bytes + Buffer.byteLength(candidate.payload) + 1;
          if (chunk.length > 0 && nextBytes > 256 * 1024) break;
          chunk.push(candidate);
          bytes = nextBytes;
          offset += 1;
        }
        // A deterministic key for the whole chunk keeps repeated deliveries
        // idempotent while allowing the relay to expand the batch. Relay also
        // accepts legacy scalar rows written by older producers.
        batches.push({
          key: chunk.length === 1 ? chunk[0].key : `batch:${chunk.map(({ key }) => key).join("\\u0000")}`,
          payload:
            chunk.length === 1 ? chunk[0].payload : JSON.stringify(chunk.map(({ payload }) => JSON.parse(payload))),
        });
      }
      await tx.query(
        "INSERT INTO madarch_outbox (key, payload) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (key) DO NOTHING",
        [batches.map((entry) => entry.key), batches.map((entry) => entry.payload)],
      );
    },
    async relay(transaction, deliver) {
      const tx = resolve(transaction);
      const { rows } = await tx.query(
        "SELECT key, payload FROM madarch_outbox WHERE payload IS NOT NULL ORDER BY pending_id LIMIT 100 FOR UPDATE SKIP LOCKED",
      );
      if (!rows.length) return 0;
      const payloads = rows.flatMap(({ payload }) => {
        if (typeof payload !== "string") throw new Error("Invalid outbox payload");
        const parsed: unknown = JSON.parse(payload);
        return Array.isArray(parsed) ? parsed.map((entry) => JSON.stringify(entry)) : [payload];
      });
      await deliver(payloads);
      await tx.query("UPDATE madarch_outbox SET payload = NULL WHERE key = ANY($1::text[])", [
        rows.map(({ key }) => key),
      ]);
      return rows.length;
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
