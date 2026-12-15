/**
 * One wake for one committed change (ALX-2181, decision 0036 section 7): the graph's writer raises a PostgreSQL
 * notification inside the transaction that publishes a draft, so it is delivered when — and only when — that
 * transaction commits, and a process that serves pages hears it on one long-lived `LISTEN` connection instead of
 * asking the store again on a timer.
 *
 * The notification is a signal, never the answer. Its payload names the scopes a publication touched and, when the
 * payload has room, the changed kinds. A reader that hears it reads the revisions and bounded deltas the commit offers. Two scopes are
 * told apart so a page reads only what it shows: `catalogue` (the published manifest's declarations, from which the
 * GraphQL schema and the navigation derive) and `fact` (the product's own kinds). A third, `run`, is a publication of
 * the fill's own orchestration kinds, which the run page and the frame's indicator follow. Removing a scope from this
 * classification only widens a reader's refresh; never the other way.
 */
import type { PoolConfig, Client as PgClient } from 'pg';
import { withSpan } from '../obs/trace.js';
import type { SqlExecutor } from '../sql-driver.js';

/** The channel every store of one database signals on. A store is one database, so the name needs no product in it. */
export const CHANGE_CHANNEL = 'madarch_changes';

/** The scopes a committed publication can move. */
export type ChangeScope = 'catalogue' | 'fact' | 'run';

export const CHANGE_SCOPES: readonly ChangeScope[] = ['catalogue', 'fact', 'run'];

/**
 * The fill's orchestration kinds (ALX-2181): a publication of one of them moves the run page's state, the frame's
 * indicator and the sidebar's pending counts, and moves neither the catalogue nor a product fact.
 */
const RUN_KINDS: ReadonlySet<string> = new Set([
  'system.run',
  'system.run-stage',
  'system.run-selection',
  'system.run-target',
  'system.chain',
  'system.unit',
  'system.unit-run',
  'system.unit-parent',
  'system.unit-replacement',
  'system.unit-cache-version',
  'system.progress',
]);

/**
 * The scopes one publication of these kinds moves, sorted by code point: a manifest declaration is the catalogue, a
 * fill orchestration kind is the run, and every other declared kind is a fact. Bookkeeping kinds of the engine
 * (`system.operation`, the assertion log's own kinds) are nobody's scope on their own; a publication that writes
 * nothing else is a fact change, because the engine writes them beside the facts it admits.
 */
export function changeScopesOf(kinds: Iterable<string>): readonly ChangeScope[] {
  const scopes = new Set<ChangeScope>();
  for (const kind of kinds) {
    if (kind.startsWith('manifest.')) scopes.add('catalogue');
    else if (RUN_KINDS.has(kind)) scopes.add('run');
    else if (!kind.startsWith('system.')) scopes.add('fact');
  }
  if (scopes.size === 0) scopes.add('fact');
  return [...scopes].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** One notification's payload: the scopes it moves. Stable so a burst of the same publication coalesces. */
export function changePayloadOf(scopes: readonly ChangeScope[], kinds?: readonly string[]): string {
  const base = { scopes: [...scopes].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)) };
  const payload = JSON.stringify({ ...base, kinds });
  // PostgreSQL limits the payload to less than 8,000 bytes. Omitted kinds tell filtered listeners to refresh conservatively.
  return Buffer.byteLength(payload) < 8_000 ? payload : JSON.stringify(base);
}

/**
 * What one payload states: the scopes it moves and, when the payload had room, every kind the commit wrote. A payload
 * that names no kinds was too long for the channel's limit, so its reader reads every kind the movement touched
 * (ALX-3478): the list is a promise of completeness, and a shortened one states nothing.
 */
export function noticeOfPayload(payload: string, includesKind?: (kind: string) => boolean): { readonly scopes: readonly ChangeScope[]; readonly kinds?: readonly string[] } | undefined {
  let held: unknown;
  try {
    held = JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
  if (typeof held !== 'object' || held === null) return undefined;
  const { scopes: listed, kinds } = held as { scopes?: unknown; kinds?: unknown };
  if (!Array.isArray(listed)) return undefined;
  const named = Array.isArray(kinds) ? kinds.filter((kind): kind is string => typeof kind === 'string') : undefined;
  if (includesKind !== undefined && !listed.includes('catalogue') && named !== undefined
      && !named.some((kind) => includesKind(kind))) return undefined;
  const scopes = CHANGE_SCOPES.filter((scope) => listed.includes(scope));
  if (scopes.length === 0) return undefined;
  // A payload whose kinds are absent, or shorter than it stated, offers no whole list: its reader reads every kind.
  const whole = Array.isArray(kinds) && named !== undefined && named.length === kinds.length;
  return { scopes, ...(whole ? { kinds: [...named].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)) } : {}) };
}

/**
 * Raises the publication's own wake inside its transaction (ALX-2181): PostgreSQL delivers it on commit and discards
 * it on rollback, so a reader never reads a change that did not land. Nothing is signalled for a publication that
 * moves no declared kind — a valuation of the assertion log alone concerns no page.
 */
export async function announceGraphChange(executor: SqlExecutor, kinds: Iterable<string>): Promise<void> {
  const changed = [...new Set(kinds)].sort();
  // The operation journal can record a refusal or a read. Its receipt and author alone publish no page facts.
  if (changed.length > 0 && changed.every(kind => kind === 'system.operation' || kind === 'system.operation-author')) return;
  const scopes = changeScopesOf(changed);
  await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
    const sql = 'SELECT pg_notify($1, $2)';
    span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
    const answer = await executor.query(sql, [CHANGE_CHANNEL, changePayloadOf(scopes, changed)]);
    span.setAttribute('db.rows', answer.rows.length);
    return answer;
  });
}

/** What a listener tells its caller: the scopes a burst of notifications named, once. */
export interface ChangeWatchOptions {
  /** How long a burst of notifications is collected before it is handed over once, in milliseconds. */
  readonly coalesceMs?: number;
  /** Limit fact wakes to matching kinds. Catalogue changes and notices without kind lists always wake the reader. */
  readonly includesKind?: (kind: string) => boolean;
  /** A connection failure the listener recovered from, or one it could not: a store that is gone is said here. */
  readonly onError?: (error: Error) => void;
  /**
   * Called once the `LISTEN` stands, on the first connection and on every one re-opened after a failure (ALX-2181): a
   * commit that landed while nothing listened raised its wake into the void, so the caller compares the revisions it
   * holds with the store's and tells its readers what moved. It is awaited, so a wake raised after this call is heard.
   */
  readonly onListening?: () => void | Promise<void>;
}

/** The listener a caller closes when its pages are gone. */
export interface ChangeListener {
  close(): Promise<void>;
}

/** The first and longest wait after a lost connection, in milliseconds: a store that restarts is listened to again. */
const RECONNECT_MS = [250, 500, 1_000, 2_000, 4_000] as const;

/**
 * Listens on one store's database for the writer's wake (ALX-2181). A burst of commits is handed over once, with the
 * union of the scopes and the kinds it named: the payload is a signal, so ten publications of the same shape still cost
 * one read of the revisions. The kinds are every kind the burst wrote (ALX-3478), and a burst whose payload named no
 * kinds is handed over without them — a reader then reads every kind, never a shortened list. The connection is re-opened
 * after a failure while the listener stands, and never after `close`.
 */
export async function listenForGraphChanges(connection: PoolConfig, onChange: (scopes: readonly ChangeScope[], kinds?: readonly string[]) => void, options: ChangeWatchOptions = {}): Promise<ChangeListener> {
  const { Client } = await import('pg');
  const coalesceMs = options.coalesceMs ?? 75;
  let closed = false;
  let client: PgClient | undefined;
  let connecting: Promise<void> | undefined;
  const pending = new Set<ChangeScope>();
  const pendingKinds = new Set<string>();
  /** Whether every payload of this burst named its kinds: one that did not leaves the burst's list unstated. */
  let kindsStated = true;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): void => {
    flushTimer = undefined;
    if (closed || pending.size === 0) return;
    const scopes = [...pending].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const kinds = kindsStated ? [...pendingKinds].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)) : undefined;
    pending.clear();
    pendingKinds.clear();
    kindsStated = true;
    try {
      onChange(scopes, kinds);
    } catch (error) {
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const collect = (notice: { readonly scopes: readonly ChangeScope[]; readonly kinds?: readonly string[] }): void => {
    for (const scope of notice.scopes) pending.add(scope);
    if (notice.kinds === undefined) kindsStated = false;
    else for (const kind of notice.kinds) pendingKinds.add(kind);
    if (pending.size === 0 || flushTimer !== undefined) return;
    flushTimer = setTimeout(flush, coalesceMs);
    flushTimer.unref?.();
  };

  const connect = async (): Promise<void> => {
    if (closed) return;
    const held = new Client({ ...connection });
    client = held;
    held.on('notification', (message) => {
      if (message.channel !== CHANGE_CHANNEL || message.payload === undefined) return;
      const notice = noticeOfPayload(message.payload, options.includesKind);
      if (notice !== undefined) collect(notice);
    });
    held.on('error', (error: Error) => {
      if (closed) return;
      options.onError?.(error);
      // The client is unusable after an error: the next attempt opens a new one.
      held.end().catch(() => undefined);
      if (client === held) client = undefined;
      schedule();
    });
    held.on('end', () => { if (!closed && client === held) { client = undefined; schedule(); } });
    await withSpan('db.connect', { 'db.system': 'postgres' }, async () => await held.connect());
    if (closed) { await held.end().catch(() => undefined); return; }
    // The identifier is the module's own constant, checked above; LISTEN takes no parameter.
    await held.query(`LISTEN ${CHANGE_CHANNEL}`);
    attempts = 0;
    // The commits this listener could not hear are read from the store now, never left to the next write: a wake that
    // names nothing new is silent for as long as nothing is written, so the comparison happens on every (re)connection.
    try {
      await options.onListening?.();
    } catch (error) {
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const schedule = (): void => {
    if (closed || reconnectTimer !== undefined) return;
    const wait = RECONNECT_MS[Math.min(attempts, RECONNECT_MS.length - 1)] as number;
    attempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      start();
    }, wait);
    reconnectTimer.unref?.();
  };

  const start = (): void => {
    if (closed || connecting !== undefined) return;
    connecting = connect().then(
      () => undefined,
      (error: unknown) => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)));
        schedule();
      },
    ).finally(() => { connecting = undefined; });
  };

  start();
  await connecting;
  if (closed) await client?.end().catch(() => undefined);

  return {
    close: async (): Promise<void> => {
      if (closed) return;
      closed = true;
      if (flushTimer !== undefined) { clearTimeout(flushTimer); flushTimer = undefined; }
      if (reconnectTimer !== undefined) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
      pending.clear();
      await connecting?.catch(() => undefined);
      const held = client;
      client = undefined;
      await held?.end().catch(() => undefined);
    },
  };
}
