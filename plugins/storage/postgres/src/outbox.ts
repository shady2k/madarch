import type { Pool } from "pg";
import type { Storage } from "@madarch/contract-storage";

export const outboxSchema = `CREATE TABLE IF NOT EXISTS madarch_outbox (
  key text PRIMARY KEY,
  payload text,
  pending_id bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX IF NOT EXISTS madarch_outbox_pending ON madarch_outbox (pending_id) WHERE payload IS NOT NULL`;

export function createOutbox(pool: Pool, initialize: () => Promise<void>): Storage["outbox"] {
  return {
    async initialize() {
      await initialize();
    },
    async execute(statement, params) {
      const result = await pool.query<Record<string, unknown>>(statement, params && [...params]);
      return { rows: Array.isArray(result) ? [] : result.rows };
    },
    async stage(tx, { key, payload }) {
      await tx.query("INSERT INTO madarch_outbox (key, payload) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [
        key,
        payload,
      ]);
    },
    async relay(tx, deliver) {
      const { rows } = await tx.query(
        "SELECT key, payload FROM madarch_outbox WHERE payload IS NOT NULL ORDER BY pending_id LIMIT 1 FOR UPDATE SKIP LOCKED",
      );
      const row = rows[0];
      if (!row) return 0;
      if (typeof row.payload !== "string") throw new Error("Invalid outbox payload");
      await deliver(row.payload);
      await tx.query("UPDATE madarch_outbox SET payload = NULL WHERE key = $1", [row.key]);
      return 1;
    },
  };
}
