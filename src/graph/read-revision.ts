import { withSpan } from '../obs/trace.js';
import type { OuterTransaction } from '../adapters/database-owner.js';
import type { GraphContract } from './contract.js';
import { bookkeepingKindNames } from './system-contract.js';

/**
 * The sequence of the last statement the product itself makes, in the caller's database snapshot.
 *
 * A read's continuation is refused when the projection it was read against has moved, and the product's own statements
 * are that projection: a page read after one would show content the cursor was not taken against. What the engine
 * writes about its own work — a run's progress, an attempt's journal, an agent-usage counter's `updated_at` — is the
 * `system` capability's bookkeeping (`bookkeepingKindNames`) and publishes no product content, so it advances neither
 * the projection nor the continuation. Counting it refused a live fill's own reading mid-run: four of one run's 219
 * scoped calls answered `CURSOR_STALE` between two pages of a listing that had not changed, every one of them a usage
 * counter's write (ALX-3836).
 *
 * Without a contract only the product's own kinds are excluded — the protected contract's bookkeeping is the same set
 * whatever the product declares — which is what the read worker's diagram cache keys on.
 */
export async function graphReadRevision(tx: OuterTransaction, contract?: GraphContract): Promise<{ revision: string; at: string }> {
  // The subject kind of an assertion is the kind of the vertex the assertion hangs on (its `system.assertion-subject`
  // edge's `to_node`) or, for a statement about a relation, the kind of the asserted edge (`assertion_edge_subject`).
  // The newest sequence is read first, so the statement is one backward walk of `recorded_sequence`'s own index that
  // steps over the bookkeeping the engine writes between two product statements, instead of a scan of every assertion.
  const sql = `SELECT coalesce((
      SELECT assertion.recorded_sequence
      FROM assertion
      CROSS JOIN LATERAL (
        SELECT coalesce(
          (SELECT subject.entity_id FROM assertion_vertex_subject
            JOIN edge attachment ON attachment.id=assertion_vertex_subject.subject_edge_id
            JOIN node subject ON subject.id=attachment.to_node
            WHERE assertion_vertex_subject.assertion_id=assertion.assertion_id),
          (SELECT stated.entity_id FROM assertion_edge_subject
            JOIN edge stated ON stated.id=assertion_edge_subject.edge_id
            WHERE assertion_edge_subject.assertion_id=assertion.assertion_id)) AS entity_id
      ) subject
      JOIN entity subject_kind ON subject_kind.id=subject.entity_id
      WHERE subject_kind.name<>ALL($1::text[])
      ORDER BY assertion.recorded_sequence DESC
      LIMIT 1
    ),0)::text AS revision, transaction_timestamp()::text AS at`;
  const answer = await withSpan('db.query', { 'db.system': 'postgres', 'db.sql.bytes': Buffer.byteLength(sql) },
    () => tx.query<{ revision: string; at: string }>(sql, [bookkeepingKindNames(contract)]));
  const row = answer.rows[0]!;
  return { revision: row.revision, at: row.at };
}
