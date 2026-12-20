import type { Pool } from "pg";
import type { Storage, StorageTransaction } from "@madarch/contract-storage";

export const outboxSchema = `CREATE TABLE IF NOT EXISTS madarch_outbox (
  key text PRIMARY KEY,
  payload text,
  pending_id bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX IF NOT EXISTS madarch_outbox_pending ON madarch_outbox (pending_id) WHERE payload IS NOT NULL`;

export function createOutbox(
  pool: Pool,
  active: WeakSet<StorageTransaction>,
  initialize: () => Promise<void>,
): Storage["outbox"] {
  return {
    async initialize() {
      await initialize();
    },
    async execute(statement, params) {
      const result = await pool.query<Record<string, unknown>>(statement, params && [...params]);
      return { rows: Array.isArray(result) ? [] : result.rows };
    },
    async stage(transaction, entries) {
      const tx = transaction as StorageTransaction;
      if (!active.has(tx)) throw new Error("Outbox requires a live transaction from this storage service");
      if (!entries.length) return;
      await tx.query(
        "INSERT INTO madarch_outbox (key, payload) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (key) DO NOTHING",
        [entries.map((entry) => entry.key), entries.map((entry) => entry.payload)],
      );
    },
    async relay(tx, deliver) {
      const { rows } = await tx.query(
        "SELECT key, payload FROM madarch_outbox WHERE payload IS NOT NULL ORDER BY pending_id LIMIT 100 FOR UPDATE SKIP LOCKED",
      );
      if (!rows.length) return 0;
      await deliver(
        rows.map(({ payload }) => {
          if (typeof payload !== "string") throw new Error("Invalid outbox payload");
          return payload;
        }),
      );
      await tx.query("UPDATE madarch_outbox SET payload = NULL WHERE key = ANY($1::text[])", [
        rows.map(({ key }) => key),
      ]);
      return rows.length;
    },
  };
}

export async function runActive<T>(
  active: WeakSet<StorageTransaction>,
  tx: StorageTransaction,
  work: (tx: StorageTransaction) => Promise<T>,
): Promise<T> {
  active.add(tx);
  try {
    return await work(tx);
  } finally {
    active.delete(tx);
  }
}
