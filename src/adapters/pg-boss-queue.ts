/**
 * The queue's pg-boss adapter (decision 0027, "Queue"): `QueueService`
 * (`src/fill/queue.ts`) served by pg-boss, running on the process's one
 * database owner (madarch-tzte.19.1) instead of a database or a pool of its
 * own. pg-boss is handed a thin `IDatabase` over the pool the owner already
 * holds, which is what makes the queue's tables live in the same database as
 * the fact log, the query projection and the orchestrator's tables, and every
 * statement pg-boss sends takes the owner's queue like any other work, so a
 * claim, a settlement and a maintenance pass are short transactions that can
 * never land inside someone else's.
 *
 * Two shapes reach the owner. The ordinary one is a statement with parameters
 * (`run`); the other is the schema creation and the migrations pg-boss sends as
 * one `BEGIN … COMMIT` text with none, which `DatabaseOwner.exec` carries
 * (madarch-tzte.19.2 added it for exactly this). An operation given a caller's
 * transaction runs its statement inside it through that transaction and never
 * touches the owner's queue: that is how decision 0027's publication enqueues or
 * settles beside the facts it writes, in one short transaction.
 *
 * The adapter adds no policy of its own beyond the mapping: `singletons` is
 * pg-boss's `exclusive` queue policy, the lease is `expireInSeconds`, the
 * retries are `retryLimit`, and the dead letter queue is the one pg-boss routes
 * a spent job into. Declarations are remembered here so an operation on a queue
 * nobody declared is refused by this adapter, naming the queue, rather than by
 * the SQL that then could not name it.
 *
 * The adapter stamps enqueue order in pg-boss’s creation time; pg-boss owns
 * limited selection, lease locking, expiry and retries (0039 item 24).
 */
import { PgBoss } from 'pg-boss';
import type { CommandResponse, Db, JobAttempt, JobWithMetadata, PgBoss as PgBossInstance } from 'pg-boss';
import { assertDeclaration, DEFAULT_QUEUE_SCHEMA, ownerDatabase, QUEUE_SCHEMA_STAMP, queueOptions } from './queue-definition.js';
export { DEFAULT_QUEUE_SCHEMA } from './queue-definition.js';
import { withSpan } from '../obs/trace.js';
import { here, raise } from '../model/raise.js';
import { byCodePoint } from '../model/order.js';
import type { DatabaseOwner } from './database-owner.js';
import { requireSchema } from './store-readiness.js';
import type { OuterTransaction } from '../history-types.js';
import type {
  ClaimedJob,
  ClaimRequest,
  DeadLetter,
  EnqueueRequest,
  EnqueueResult,
  FailOutcome,
  QueueDeclaration,
  QueueService,
  RunJobState,
} from '../fill/queue.js';

/** The most dead letters one read answers: the bound the database itself takes for a list read. */
const MAX_DEAD_LETTERS = 100_000;

/**
 * The attempt a settlement named is no longer the one the queue hands out: its claim lapsed and the job belongs to the
 * queue's next attempt (ALX-2077). The queue's contract is unchanged — a settlement that is not this attempt's is still
 * refused and nothing is written — but the refusal carries its own type, so the worker whose claim lapsed treats it as
 * the normal outcome it is instead of as an error that ends the process.
 */
export class JobClaimLapsedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobClaimLapsedError';
  }
}

export interface PgBossQueueOptions {
  /** The process's database owner, opened once and lent: the queue never opens a second database. */
  owner: DatabaseOwner;
  /** The schema the queue's tables live in; `pgboss` when it is left out. */
  schema?: string;
  /**
   * Whether the adapter runs pg-boss's own background passes while the process
   * lives: expired leases and quiet heartbeats are recovered there without
   * anyone asking. On by default; a test that wants recovery only when it asks
   * for it turns it off.
   */
  supervise?: boolean;
  /**
   * How many seconds apart those passes run, at least 1 and at most 3600; 60
   * when it is left out. A shorter interval recovers a killed worker sooner and
   * costs the database a pass per interval. It is also the interval at which a
   * queue's own sweep comes due — pg-boss sweeps a queue only when its monitor
   * claim is due, which it otherwise takes once a minute whatever this is — so
   * `recover` inside that window asks for a pass the queue is not due yet and
   * the next pass takes it.
   */
  superviseIntervalSeconds?: number;
  /** Where a pg-boss error is logged; the process's error stream when it is left out. */
  log?: (line: string) => void;
}

/** A caller's transaction, shaped for pg-boss: `db` in the options of one call. */
function transactionDatabase(transaction: OuterTransaction): Db {
  return {
    executeSql: async (text: string, values?: unknown[]) => {
      const { rows } = await withSpan('db.pg-boss-queue.transactionDatabase', { 'db.system': 'postgres' }, async () => await transaction.query(text, values));
      return { rows };
    },
  };
}

/**
 * Whether pg-boss settled the job the call named. The published type of the
 * answer it hands back is empty, while the runtime answers `{ jobs, requested,
 * affected, settled }`; a count of zero is what it reports for a job that was
 * not the attempt in force any more, which is exactly the late worker's answer.
 * The count is read through the runtime shape and pinned by the tests.
 */
function settled(answer: CommandResponse): boolean {
  const affected = (answer as { affected?: number }).affected;
  return typeof affected === 'number' && affected > 0;
}

/**
 * The job of one attempt, in the shape every settle and refresh takes: its id
 * and the attempt it was claimed as. pg-boss fences the statement to that
 * attempt, so a worker whose claim was handed out again cannot settle it.
 */
function attemptOf(job: ClaimedJob): JobAttempt {
  return { id: job.id, retryCount: job.attempt };
}

/** The reason a failed attempt carried, as pg-boss stores it on the job's output. */
function reasonOf(output: object | null): string | null {
  if (output === null) return null;
  const value = (output as { value?: unknown }).value;
  if (typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string') {
    return (value as { message: string }).message;
  }
  return null;
}

/**
 * Whether a queue still holds an unfinished job for one singleton key, read on an executor the caller already holds: a
 * caller standing in its own write transaction asks the question there, because the store's owner refuses a statement
 * outside the transaction it already gave out, and that fence is where the answer about ownership is taken (ALX-2024).
 */
export async function holdsUnfinishedIn(
  executor: Pick<OuterTransaction, 'query'>,
  options: { readonly queue: string; readonly singletonKey: string; readonly schema?: string },
): Promise<boolean> {
  return await withSpan('queue.holds-unfinished', { 'madarch.queue': options.queue }, async () => {
    // `state` is pg-boss's own enum, declared created, retry, active, completed, cancelled, failed, so
    // `state <= 'active'` is exactly the predicate its exclusive index reads: the key is held while a job
    // of it is created, waiting or claimed.
    const held = await executor.query<{ held: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM ${options.schema ?? DEFAULT_QUEUE_SCHEMA}.job WHERE name = $1 AND COALESCE(singleton_key, '') = $2 AND state <= 'active') AS held`,
      [options.queue, options.singletonKey],
    );
    return held.rows[0]?.held === true;
  });
}

/** Ownership by this exact run, including a retained job that already exhausted its attempts. */
async function runJobStateIn(
  executor: Pick<OuterTransaction, 'query'>,
  options: { readonly queue: string; readonly singletonKey: string; readonly runId: string; readonly schema: string },
): Promise<RunJobState> {
  return await withSpan('queue.run-job-state', { 'madarch.queue': options.queue, 'madarch.run': options.runId }, async () => {
    const found = await executor.query<{ unfinished: boolean }>(
      `SELECT state <= 'active' AS unfinished FROM ${options.schema}.job
       WHERE name = $1 AND singleton_key = $2 AND data->>'runId' = $3
       ORDER BY unfinished DESC LIMIT 1`,
      [options.queue, options.singletonKey, options.runId],
    );
    const job = found.rows[0];
    return job === undefined ? 'absent' : job.unfinished ? 'unfinished' : 'finished';
  });
}

/**
 * Whether any of these singleton keys currently has a live active claim, asked as one set: the units of one run are
 * read in one statement, so a run of thousands of units costs one read and not one per unit (ALX-2172). Unclaimed
 * `created`/`retry` jobs and expired `active` claims left behind by a dead process are not live workers (ALX-3949).
 * When `lock` is true, lock every unfinished job row, including queued jobs, so no unit can be claimed
 * between the ownership check and the destructive write. Active heartbeats commit before their deadline is evaluated.
 */
export async function holdsAnyUnfinishedIn(
  executor: Pick<OuterTransaction, 'query'>,
  options: { readonly queue: string; readonly singletonKeys: readonly string[]; readonly schema?: string; readonly lock?: boolean },
): Promise<boolean> {
  if (options.singletonKeys.length === 0) return false;
  const schema = options.schema ?? DEFAULT_QUEUE_SCHEMA;
  return await withSpan('queue.holds-any-unfinished', { 'madarch.queue': options.queue, 'madarch.keys': options.singletonKeys.length }, async () => {
    const sql = options.lock === true
      ? `WITH active AS (
           SELECT state, started_on, expire_seconds, heartbeat_on, heartbeat_seconds
           FROM ${schema}.job
           WHERE name = $1
             AND state <= 'active'
             AND singleton_key = ANY($2::text[])
           FOR SHARE
         )
         SELECT EXISTS(
           SELECT 1 FROM active
           WHERE state = 'active' AND started_on + expire_seconds * interval '1 second' > clock_timestamp()
             AND (heartbeat_seconds IS NULL OR COALESCE(heartbeat_on, started_on) + heartbeat_seconds * interval '1 second' > clock_timestamp())
         ) AS held`
      : `SELECT EXISTS(
           SELECT 1 FROM ${schema}.job
           WHERE name = $1
             AND state = 'active'
             AND started_on + expire_seconds * interval '1 second' > clock_timestamp()
             AND (heartbeat_seconds IS NULL OR COALESCE(heartbeat_on, started_on) + heartbeat_seconds * interval '1 second' > clock_timestamp())
             AND singleton_key = ANY($2::text[])
         ) AS held`;
    const held = await executor.query<{ held: boolean }>(sql, [options.queue, [...options.singletonKeys]]);
    return held.rows[0]?.held === true;
  });
}

class PgBossQueue implements QueueService {
  private readonly declared = new Map<string, QueueDeclaration>();
  private stopping: Promise<void> | undefined;
  private readonly detach: () => void;

  constructor(
    private readonly boss: PgBossInstance,
    /** The owner of every queue transaction. */
    private readonly owner: DatabaseOwner,
    /** The schema of pg-boss's own tables. */
    private readonly schema: string,
  ) {
    this.detach = owner.onClose(async () => { await this.stop(); });
  }

  private declarationOf(queue: string): QueueDeclaration {
    const declaration = this.declared.get(queue);
    if (declaration === undefined) {
      raise(`the queue "${queue}" was never declared on the database owner "${this.owner.location}": declare it before enqueuing, claiming or settling work in it`);
    }
    return declaration;
  }

  async declare(declaration: QueueDeclaration): Promise<void> {
    // A declaration is applied to the queue as it stands, not only to a queue that
    // does not exist yet: pg-boss creates a queue once and its `create_queue` never
    // touches the row again, so a product that changes a stage's limits would
    // otherwise keep the old ones silently. The singleton rule is the exception,
    // which pg-boss refuses to change after creation; this adapter refuses it by
    // name before that.
    const judged: QueueDeclaration = {
      name: declaration.name,
      leaseSeconds: declaration.leaseSeconds,
      retries: declaration.retries,
      retryDelaySeconds: declaration.retryDelaySeconds,
      retryBackoff: declaration.retryBackoff,
      ...(declaration.heartbeatSeconds === undefined ? {} : { heartbeatSeconds: declaration.heartbeatSeconds }),
      ...(declaration.singletons === undefined ? {} : { singletons: declaration.singletons }),
      ...(declaration.deadLetter === undefined ? {} : { deadLetter: declaration.deadLetter }),
    };
    assertDeclaration(judged, this.declared);
    const existing = await this.boss.getQueue(judged.name);
    if (existing === null) {
      raise(`the queue "${judged.name}" is not prepared in ${this.owner.location}: prepare the store with this queue declaration before opening its clients`);
    }
    const holdsSingletons = existing !== null && existing.policy === 'exclusive';
    if (existing !== null && holdsSingletons !== (judged.singletons === true)) {
      raise(
        `the queue "${judged.name}" was already created ${holdsSingletons ? 'holding one unfinished job per singleton key' : 'holding no singletons'}, and a queue's singleton rule cannot change after it is created: take the change to a queue of its own name, or declare it as it stands`,
      );
    }
    const { policy, ...updatable } = queueOptions(judged);
    try {
      await this.boss.updateQueue(judged.name, {
        ...updatable,
        // Absent means "no heartbeat" and "no dead letter queue", and pg-boss reads
        // an absent key as "leave as it was": nulls are the way to say the queue has
        // none.
        heartbeatSeconds: judged.heartbeatSeconds ?? null,
        deadLetter: judged.deadLetter ?? null,
      });
    } catch (error) {
      // The declaration did not land, so this client does not hold it.
      raise(`the queue "${judged.name}" settings were not applied, so it stands as it was: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.declared.set(judged.name, judged);
  }

  async enqueue<Data>(request: EnqueueRequest<Data>): Promise<EnqueueResult> {
    const declaration = this.declarationOf(request.queue);
    if (declaration.singletons === true && request.singletonKey === undefined) {
      raise(`the queue "${request.queue}" holds one unfinished job per singleton key, and the enqueue named none: pass the key the job is unique by`);
    }
    if (request.singletonKey === '') {
      raise(`the enqueue into the queue "${request.queue}" named an empty singleton key: a key is the name a job is unique by, and the queue folds an empty one with no key at all, so it would hold every job of the queue back`);
    }
    if (declaration.singletons !== true && request.singletonKey !== undefined) {
      raise(`the queue "${request.queue}" holds no singletons, and the enqueue named the singleton key "${request.singletonKey}": a key only holds a job back on a queue declared with singletons`);
    }
    if (request.priority !== undefined && !Number.isInteger(request.priority)) {
      raise(`the enqueue into the queue "${request.queue}" named the priority ${String(request.priority)}: a priority is a whole number, higher claimed first`);
    }
    const enqueued = async (transaction: OuterTransaction): Promise<EnqueueResult> => await withSpan('queue.enqueue', { 'madarch.queue': request.queue }, async () => {
      const id = await this.boss.send({
        name: request.queue,
        data: request.data as object,
        options: {
          ...(request.priority === undefined ? {} : { priority: request.priority }),
          ...(request.singletonKey === undefined ? {} : { singletonKey: request.singletonKey }),
          ...(request.startAfter === undefined ? {} : { startAfter: request.startAfter }),
          db: transactionDatabase(transaction),
        },
      });
      if (id === null) return { created: false, id: null };
      // Raise in PostgreSQL so catching this refusal cannot commit the
      // provisional send in an unsupported caller transaction.
      await transaction.query(`DO $$ BEGIN
        IF current_setting('transaction_isolation') <> 'read committed' THEN
          RAISE EXCEPTION 'queue enqueue reservations require a READ COMMITTED transaction';
        END IF;
      END $$`);
      // Sample the clock once. Retained predecessors include our earlier sends
      // in every state, but never this send's provisional pg-boss timestamp.
      const initial = await transaction.query<{ floor: string; slot: string | null }>(
        `SELECT ceil(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS floor,
          ceil(extract(epoch FROM (SELECT max(created_on) FROM ${this.schema}.job
            WHERE name = $1 AND id <> $2::uuid)) * 1000 + 1)::bigint::text AS slot`,
        [request.queue, id],
      );
      const floor = BigInt(initial.rows[0]!.floor);
      let slot = initial.rows[0]!.slot === null ? floor : BigInt(initial.rows[0]!.slot);
      if (slot < floor) slot = floor;
      for (;;) {
        // Two-int advisory keys do not overlap bigint keys (pg-boss SHA keys,
        // graph hashes and schema locks). The only other two-int repo key is
        // (739141, 1). Reserve the negative first-key band around -2^30:
        // first = -2^30 + floor(epoch_ms / 2^31), second = epoch_ms mod 2^31.
        // PostgreSQL's entire finite timestamptz range fits that negative band.
        // This is store-wide, across queue names and queue schemas; no holder
        // is ever waited for. Transaction end releases all its reservations.
        const reserved = await transaction.query<{ acquired: boolean }>(
          `SELECT pg_try_advisory_xact_lock(
            (-1073741824 + floor($1::numeric / 2147483648))::integer,
            ($1::numeric - floor($1::numeric / 2147483648) * 2147483648)::integer) AS acquired`,
          [slot.toString()],
        );
        if (!reserved.rows[0]!.acquired) { slot += 1n; continue; }
        // A new READ COMMITTED statement is essential: a producer could commit
        // between our initial read and the successful nonblocking reservation.
        const retained = await transaction.query<{ slot: string | null }>(
          `SELECT ceil(extract(epoch FROM max(created_on)) * 1000 + 1)::bigint::text AS slot
            FROM ${this.schema}.job WHERE name = $1 AND id <> $2::uuid`,
          [request.queue, id],
        );
        const next = retained.rows[0]!.slot === null ? floor : BigInt(retained.rows[0]!.slot);
        // slot starts at or above floor and only increases throughout this loop.
        if (next > slot) {
          slot = next > floor ? next : floor;
          continue;
        }
        break;
      }
      await transaction.query(
        `UPDATE ${this.schema}.job SET created_on = timestamptz 'epoch' + $3::bigint * interval '1 millisecond'
          WHERE name = $1 AND id = $2::uuid`,
        [request.queue, id, slot.toString()],
      );
      return { created: true, id };
    });
    return request.transaction === undefined ? this.owner.transaction('write', enqueued) : enqueued(request.transaction);
  }

  async claim<Data>(request: ClaimRequest): Promise<ClaimedJob<Data>[]> {
    this.declarationOf(request.queue);
    const limit = request.limit ?? 1;
    if (!Number.isInteger(limit) || limit < 1) {
      raise(`the claim of the queue "${request.queue}" asked for ${String(request.limit)} jobs: a claim takes a whole number of jobs, at least 1`);
    }
    // pg-boss selects by priority and created_on before LIMIT. Adapter enqueues
    // have distinct millisecond places; external ties sort only selected IDs.
    const jobs = await withSpan('queue.claim', { 'madarch.queue': request.queue }, async () => await this.boss.fetch<Data & object>(request.queue, { batchSize: limit, includeMetadata: true }));
    return jobs
      .slice()
      .sort((left, right) => right.priority - left.priority || left.createdOn.getTime() - right.createdOn.getTime() || byCodePoint(left.id, right.id))
      .map((job) => this.claimed(job));
  }

  private claimed<Data>(job: JobWithMetadata<Data>): ClaimedJob<Data> {
    return {
      id: job.id,
      queue: job.name,
      attempt: job.retryCount,
      // The job's own allowance, not the queue's latest declaration: pg-boss
      // stamps it on the job when it is enqueued, and a settle is judged by it.
      retries: job.retryLimit,
      data: job.data,
      leaseSeconds: job.expireInSeconds,
    };
  }

  /**
   * The job as this queue's own, refusing one claimed from another: a settle or
   * a heartbeat naming the wrong queue would settle nothing and read as a lost
   * claim, which hides the caller's mistake behind the queue's own answer.
   */
  private jobOf(queue: string, job: ClaimedJob): JobAttempt {
    this.declarationOf(queue);
    if (job.queue !== queue) {
      raise(`the job "${job.id}" was claimed from the queue "${job.queue}", and it was given to the queue "${queue}": settle or heartbeat a job in the queue it was claimed from`);
    }
    return attemptOf(job);
  }

  async fence(job: ClaimedJob, transaction: OuterTransaction): Promise<boolean> {
    this.jobOf(job.queue, job);
    return await withSpan('queue.fence', { 'madarch.queue': job.queue, 'madarch.attempt': job.attempt }, async () => {
      // Lock first, then sample database time: a lock wait must not accept an
      // attempt using the statement's earlier snapshot time. The lock also
      // serializes pg-boss complete, retry, cancellation and expiry transitions.
      const locked = await transaction.query<{ id: string }>(
        `SELECT id FROM ${this.schema}.job WHERE name = $1 AND id = $2::uuid FOR UPDATE`,
        [job.queue, job.id],
      );
      if (locked.rows.length === 0) return false;
      return await this.isActive(job, transaction);
    });
  }

  async isActive(job: ClaimedJob, transaction: OuterTransaction): Promise<boolean> {
    this.jobOf(job.queue, job);
    return await withSpan('queue.is-active', { 'madarch.queue': job.queue, 'madarch.attempt': job.attempt }, async () => {
      const checked = await transaction.query<{ accepted: boolean }>(
        `SELECT state = 'active' AND retry_count = $3
          AND started_on + expire_seconds * interval '1 second' > clock_timestamp()
          AND (heartbeat_seconds IS NULL OR heartbeat_on + heartbeat_seconds * interval '1 second' > clock_timestamp()) AS accepted
         FROM ${this.schema}.job WHERE name = $1 AND id = $2::uuid`,
        [job.queue, job.id, job.attempt],
      );
      return checked.rows[0]?.accepted === true;
    });
  }

  async isCompleted(
    job: ClaimedJob, transaction: OuterTransaction,
    operation: { readonly unitUid: string; readonly key: string },
  ): Promise<boolean> {
    this.jobOf(job.queue, job);
    return await withSpan('queue.is-completed', { 'madarch.queue': job.queue, 'madarch.attempt': job.attempt }, async () => {
      const { rows } = await transaction.query<{ id: string }>(
        `SELECT id FROM ${this.schema}.job
         WHERE name = $1 AND id = $2::uuid AND retry_count = $3 AND state = 'completed'
           AND output->'operationReceipt' = $4::jsonb`,
        [job.queue, job.id, job.attempt, JSON.stringify(operation)],
      );
      return rows.length === 1;
    });
  }

  async holdsUnfinished(queue: string, singletonKey: string, transaction?: OuterTransaction): Promise<boolean> {
    const declaration = this.declarationOf(queue);
    if (declaration.singletons !== true) {
      raise(`the read of the unfinished jobs of the queue "${queue}" named the singleton key "${singletonKey}", and the queue holds no singletons: a key only holds a job back on a queue declared with singletons`);
    }
    if (singletonKey === '') {
      raise(`the read of the unfinished jobs of the queue "${queue}" named an empty singleton key: the queue folds an empty key with no key at all, so the answer would be about every job of the queue`);
    }
    const read = async (executor: Pick<OuterTransaction, 'query'>): Promise<boolean> => await holdsUnfinishedIn(executor, { schema: this.schema, queue, singletonKey });
    return transaction === undefined ? await this.owner.transaction('snapshot', read) : await read(transaction);
  }

  async runJobState(queue: string, singletonKey: string, runId: string, transaction?: OuterTransaction): Promise<RunJobState> {
    const declaration = this.declarationOf(queue);
    if (declaration.singletons !== true) {
      raise(`the read of the unfinished jobs of the queue "${queue}" named the singleton key "${singletonKey}", and the queue holds no singletons: a key only holds a job back on a queue declared with singletons`);
    }
    if (singletonKey === '') {
      raise(`the read of the unfinished jobs of the queue "${queue}" named an empty singleton key: the queue folds an empty key with no key at all, so the answer would be about every job of the queue`);
    }
    const read = async (executor: Pick<OuterTransaction, 'query'>): Promise<RunJobState> => await runJobStateIn(executor, { schema: this.schema, queue, singletonKey, runId });
    return transaction === undefined ? await this.owner.transaction('snapshot', read) : await read(transaction);
  }

  async holdsAnyUnfinished(queue: string, singletonKeys: readonly string[], transaction?: OuterTransaction): Promise<boolean> {
    this.declarationOf(queue);
    const read = async (executor: Pick<OuterTransaction, 'query'>): Promise<boolean> => await holdsAnyUnfinishedIn(executor, { schema: this.schema, queue, singletonKeys, lock: transaction !== undefined });
    if (singletonKeys.length === 0) return false;
    return transaction === undefined ? await this.owner.transaction('snapshot', read) : await read(transaction);
  }

  async heartbeat(queue: string, job: ClaimedJob): Promise<boolean> {
    const attempt = this.jobOf(queue, job);
    return await withSpan('queue.heartbeat', { 'madarch.queue': queue, 'madarch.attempt': job.attempt }, async () => await this.owner.transaction('write', async tx => {
      // Keep the claim locked through refresh. pg-boss touch uses the transaction's start time, which can precede
      // a row-lock wait. Renew from the database clock after the lock and liveness check.
      if (!await this.fence(job, tx)) return false;
      const updated = await tx.query<{ id: string }>(
        `UPDATE ${this.schema}.job SET heartbeat_on = clock_timestamp()
         WHERE name = $1 AND id = $2::uuid AND state = 'active' AND retry_count = $3
         RETURNING id`,
        [queue, attempt.id, attempt.retryCount],
      );
      return updated.rows.length > 0;
    }));
  }

  async complete(queue: string, job: ClaimedJob, output?: object, transaction?: OuterTransaction): Promise<boolean> {
    const answer = await this.boss.complete(queue, this.jobOf(queue, job), output ?? null, transaction === undefined ? undefined : { db: transactionDatabase(transaction) });
    return settled(answer);
  }

  async fail(queue: string, job: ClaimedJob, reason: string, transaction?: OuterTransaction): Promise<FailOutcome> {
    const attempt = this.jobOf(queue, job);
    const answer = await this.boss.fail(queue, attempt, { value: { message: reason } }, transaction === undefined ? undefined : { db: transactionDatabase(transaction) });
    if (!settled(answer)) {
      throw new JobClaimLapsedError(`${here()}: the job "${job.id}" of the queue "${queue}" was not failed: its attempt ${String(job.attempt)} is no longer the one the queue hands out, or the claim lapsed and the job is already somewhere else`);
    }
    // The answer is what the settlement did, and pg-boss judges it on the job's
    // own allowance (`retry_count < retry_limit`), which the job carries from
    // its enqueue. Reading the queue's latest declaration here would answer
    // `retry` for a job pg-boss has just failed for good.
    return job.attempt < job.retries ? 'retry' : 'failed';
  }

  async recover(queue: string): Promise<void> {
    this.declarationOf(queue);
    await this.boss.supervise(queue);
  }

  async deadLetters<Data>(queue: string, options?: { limit?: number }): Promise<DeadLetter<Data>[]> {
    const declaration = this.declarationOf(queue);
    if (declaration.deadLetter === undefined) {
      return [];
    }
    const limit = options?.limit ?? MAX_DEAD_LETTERS;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DEAD_LETTERS) {
      raise(`the read of the queue "${queue}"'s dead letters asked for ${String(options?.limit)} of them: a limit is a whole number between 1 and ${String(MAX_DEAD_LETTERS)}`);
    }
    // The queue lists its dead letters oldest first and offers no order of its
    // own, so the whole list is read — at most the bound the database takes for
    // one read — and the newest of it are answered. Asking the queue for `limit`
    // rows directly would answer the *oldest* ones, which is not what "newest
    // first, at most the number asked for" means.
    const jobs = await this.boss.findJobs<Data & object>(declaration.deadLetter, { limit: MAX_DEAD_LETTERS });
    return jobs
      .map((job) => this.deadLetter(job, declaration.deadLetter as string))
      .sort((left, right) => right.deadLetteredAt - left.deadLetteredAt)
      .slice(0, limit);
  }

  private deadLetter<Data>(job: JobWithMetadata<Data>, deadLetterQueue: string): DeadLetter<Data> {
    return {
      // The copy has an id of its own; the job it was copied from is the source
      // pg-boss keeps beside it.
      id: job.id,
      jobId: job.sourceId ?? job.id,
      queue: deadLetterQueue,
      sourceQueue: job.sourceName,
      data: job.data,
      reason: reasonOf(job.sourceOutput),
      retriesSpent: job.sourceRetryCount ?? 0,
      deadLetteredAt: job.createdOn.getTime(),
    };
  }

  async job<Output = unknown>(queue: string, id: string): Promise<{ readonly state: 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed'; readonly output?: Output; readonly reason?: string } | null> {
    return await withSpan('queue.job.read', { 'madarch.queue': queue }, async () => {
      const held = await this.boss.getJobById<object>(queue, id);
      if (held === null) return null;
      const output = (held as { output?: unknown }).output;
      const reason = typeof output === 'object' && output !== null ? reasonOf(output) : null;
      return { state: held.state, ...(output === null || output === undefined ? {} : { output: output as Output }), ...(reason === null ? {} : { reason }) };
    });
  }

  async stop(): Promise<void> {
    // One stop, answered to every caller: the owner this client is lent to stops
    // it as it closes (madarch-64o5.74), and a case that stopped it on its own
    // path before that asks a second time.
    if (this.stopping !== undefined) return await this.stopping;
    this.detach();
    this.stopping = this.boss.stop({ graceful: false });
    return await this.stopping;
  }
}

/** Attaches a queue client to an explicitly prepared store. The owner remains the caller's. */
export async function createPgBossQueue(options: PgBossQueueOptions): Promise<QueueService> {
  const { owner } = options;
  const schema = options.schema ?? DEFAULT_QUEUE_SCHEMA;
  await requireSchema(owner, `queue:${schema}`, QUEUE_SCHEMA_STAMP);
  const superviseInterval = options.superviseIntervalSeconds ?? 60;
  const boss = new PgBoss({
    backend: 'postgres',
    db: ownerDatabase(owner),
    schema,
    migrate: false,
    createSchema: false,
    // Stats partitions and automatic index rebuilds are DDL, not lease recovery.
    persistQueueStats: false,
    reindex: false,
    supervise: options.supervise ?? true,
    superviseIntervalSeconds: superviseInterval,
    monitorIntervalSeconds: superviseInterval,
    schedule: false,
  });
  boss.on('error', (error: Error) => {
    const line = `pg-boss at ${owner.location}: ${error.message}`;
    if (options.log !== undefined) options.log(line);
    else console.error(line);
  });
  try {
    await boss.start();
  } catch (error) {
    // A start that failed halfway may have armed a pass already: stop what it armed.
    await boss.stop({ graceful: false }).catch(() => undefined);
    throw error;
  }
  const queue = new PgBossQueue(boss, owner, schema);
  return queue;
}
