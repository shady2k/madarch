import { withSpan } from '../obs/trace.js';
import type { OuterTransaction } from '../adapters/database-owner.js';

/** Last published assertion sequence in the caller's database snapshot. */
export async function graphReadRevision(tx: OuterTransaction): Promise<{ revision: string; at: string }> {
  const sql = 'SELECT coalesce(max(recorded_sequence),0)::text AS revision, transaction_timestamp()::text AS at FROM assertion';
  const answer = await withSpan('db.query', { 'db.system': 'postgres', 'db.sql.bytes': Buffer.byteLength(sql) },
    () => tx.query<{ revision: string; at: string }>(sql));
  const row = answer.rows[0]!;
  return { revision: row.revision, at: row.at };
}
