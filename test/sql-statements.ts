/**
 * A statement counter for the SQL budgets (madarch-uu83n): the harness wraps the
 * `SqlExecutor` a case hands the product, so every statement the product sends
 * through it is counted and no production code exists only to count.
 *
 * What a counter counts is one `query` call of the executor: the store's own
 * transaction control (`BEGIN`, `COMMIT`, `SET`) and the schema text a caller
 * sends through `exec` never pass through the executor a case wraps, so they are
 * not statements here. That is the level a repeated read is visible at: one call
 * is one statement the store answers, and a batched read turned into a per-item
 * loop turns one call into one per item.
 *
 * The same wrapper counts the rows each statement returned, because a read can
 * hydrate more without sending more statements: a per-item loop is a statement
 * count's business, and a whole-run read where one unit was asked for is the
 * row count's (madarch-uu83n, the review's third finding).
 *
 * Each statement is labelled with the span it was sent in
 * (`src/obs/trace.ts`'s `currentSpan`). The label is the phase a reader of the
 * trace sees, so a count names the work behind it instead of only a total; a
 * statement sent outside every span is labelled `no span` and is never hidden.
 */
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { OuterTransaction } from '../src/history-types.js';
import { currentSpan } from '../src/obs/trace.js';

/** The label of a statement that ran outside every span. */
export const NO_SPAN = 'no span';

/** What a counter answers: the statements sent through the executors it wrapped. */
export interface StatementTally {
  /** Statements counted since the last `reset`, across every phase. */
  readonly statements: number;
  /** The rows those statements returned since the last `reset`: the volume a read hydrated. */
  readonly rows: number;
  /** The same statements by the span they were sent in, in code-point order of the label. */
  bySpan(): ReadonlyMap<string, number>;
  /** Starts a new phase: later statements count from zero, and the instrumentation stays. */
  reset(): void;
}

/** The span a statement was sent in: the innermost span the scheduler holds for this work. */
function spanLabel(): string {
  // The API's `Span` is the SDK's `SpanImpl` at run time, and `ReadableSpan.name` is that class's own field
  // (`@opentelemetry/sdk-trace-base`); the API interface simply does not spell it.
  const span = currentSpan() as unknown as { readonly name?: unknown } | undefined;
  return typeof span?.name === 'string' && span.name !== '' ? span.name : NO_SPAN;
}

/**
 * Wraps `owner`'s executors and answers their tally. The owner keeps its own
 * identity: every operation of the product holds the same object it was given,
 * so a host that asks which owner an executor belongs to still gets this one.
 * The transaction handed to the caller is the store's own object for the same
 * reason, instrumented in place and instrumented once.
 */
export function countStatements(owner: DatabaseOwner): StatementTally {
  let total = 0;
  let returned = 0;
  const spans = new Map<string, number>();
  const instrumented = new WeakSet<object>();

  const record = (rows: number): void => {
    total += 1;
    returned += rows;
    const label = spanLabel();
    spans.set(label, (spans.get(label) ?? 0) + 1);
  };

  const instrument = (executor: OuterTransaction): void => {
    if (instrumented.has(executor)) return;
    instrumented.add(executor);
    const query = executor.query.bind(executor);
    executor.query = async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<{ rows: Row[] }> => {
      const answer = await query<Row>(sql, values);
      record(answer.rows.length);
      return answer;
    };
  };

  const transaction = owner.transaction.bind(owner);
  const run = owner.run.bind(owner);
  owner.transaction = (kind, work, options) => transaction(kind, async (tx) => {
    instrument(tx);
    return await work(tx);
  }, options);
  owner.run = (work) => run(async (executor) => {
    instrument(executor);
    return await work(executor);
  });

  return {
    get statements() { return total; },
    get rows() { return returned; },
    bySpan: () => new Map([...spans.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))),
    reset: () => { total = 0; returned = 0; spans.clear(); },
  };
}
