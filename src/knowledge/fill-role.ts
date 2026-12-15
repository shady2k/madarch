import { FillPlanChanged } from '../fill/admission.js';
/**
 * The fill role (madarch-8bdc.9): a process of the same binary that takes pressed fills from each product's store queue and
 * runs them, writing through the one storage module. It is started by the home's server (`madarch start`, one, at a lower scheduling priority,
 * so a fill never takes a core from the answers) or by hand (`madarch --role fill`), and several of them may run against
 * one store: the queue's claim hands each job to exactly one of them.
 */
import { pluginAgentOptions } from './agents.js';
import { requestStorePreparation } from '../product/store-preparation.js';
import { withAssertionContract } from '../graph/system-contract.js';
import { readPublishedManifest } from '../graph/manifest-publication.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { withManifestContract } from '../graph/manifest-contract.js';
import type { FillStateDatabase } from '../graph/fill-state.js';
import type { OuterTransaction } from '../history-types.js';
import { EMPTY_CONTRACT } from '../graph/contract.js';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readProductLocation } from '../product/manifest.js';
import { startKnowledgeFill } from './fill-run.js';
import { claimFillRun, FILL_RUN_QUEUE, openFillRunQueue, settleFillRun, startClaimHeartbeat } from '../fill/run-jobs.js';
import { withSpan, withSpanSync } from '../obs/trace.js';
import { clearRunControl, failRequestedFill, peekRunControl, readFillEnd, writeCancelledEndIfUnfinished, writeFillEndIfAbsent } from '../graph/fill-orchestration.js';
import { readRun } from '../graph/fill-state.js';
import { cancelRun, failAndSettleRun, type RunCleanupContext } from '../fill/orchestrator.js';
import { setProductOperationRunState } from '../graph/operation-host.js';
import { declareFileTextQueue, serveFileTexts } from './file-texts.js';
import { declarePinnedTextIndexQueue, PINNED_TEXT_QUEUE, servePinnedTextIndexes } from './pinned-text-build.js';
import { closeFileTextSessions, readBlobThroughPlugin } from '../plugin/file-reads.js';
import { readPluginsUnconfined } from './settings.js';
import { refuseStarts, stopStoreForExit } from '../adapters/postgres-cluster.js';

/**
 * One poll of a person's pause or stop, as `--role fill` takes it every quarter second: the control the api wrote is read
 * from the store and taken by the run's own state machine (madarch-8bdc.9). A poll that ends with the run reads nothing
 * after it, which is why the api cancels a paused run instead of writing a stop no poll would take (ALX-2160).
 *
 * The read does not take the control (ALX-2172): the press is cleared only once the run itself has taken it, so a stop
 * written before the run's service was ready waits for the next poll instead of being read away and lost — measured on the
 * ALX-2025 rerun #9, where a confirmed stop left the run `running` for forty polls.
 */
export async function takeRunControl(
  run: { readonly control: (action: 'pause' | 'stop') => Promise<unknown> },
  read: () => Promise<'pause' | 'stop' | null>,
  clear: (action: 'pause' | 'stop') => Promise<void> = async () => undefined,
): Promise<'pause' | 'stop' | null> {
  const action = await read();
  if (action === null) return null;
  const answer = await run.control(action).catch(() => undefined);
  const refused = answer === undefined || (typeof answer === 'object' && answer !== null && (answer as { readonly ok?: unknown }).ok === false);
  if (refused) return action;
  await clear(action).catch(() => undefined);
  return action;
}

/** The owner one store is read through, as `startKnowledgeFill` takes it: derived, so this module holds no connection. */
type StoreOwner = NonNullable<Parameters<typeof startKnowledgeFill>[0]['database']>;

/** One store the role watches: its folder, the connection its queue runs on, and the queue of the fills it was asked. */
interface Watched {
  readonly storeFolder: string;
  readonly owner: StoreOwner;
  readonly queue: Awaited<ReturnType<typeof openFillRunQueue>>;
  nextIndexSweep?: number;
}

export interface FillRoleOptions {
  /** The knowledge root the products' stores stand in (`<madarch home>/madarch/knowledge`). */
  readonly knowledgeRoot: string;
  readonly log?: (line: string) => void;
  /** Opens one store's connection: the process that owns the binary hands this in, so the role holds no database of its own. */
  readonly openStore: (databaseFolder: string) => Promise<StoreOwner>;
  /** Ends the loop after this many actions a claim did not answer — a test drives the role by its own signals. */
  readonly idle?: () => boolean;
  /** The parent API. On its exit the role finishes a claimed agent run and takes no more jobs. */
  readonly parentPid?: number;
  /**
   * Ends the file-read plugin sessions this process opened: the role's own module hands it in, so a reader that a plugin
   * never closes is visible as a test's fixture rather than as a hang.
   */
  readonly closeReadSessions?: () => Promise<void>;
  /** Adapter discovery and tool environment: the process's own when left out. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The environment the role reads its machine's settings from (`MADARCH_HOME` names where `settings.json` stands). A
   * role started with `--home` reads the settings beside that home, while `env` keeps the account's own `MADARCH_HOME`
   * for tools and agents.
   */
  readonly settingsEnv?: Readonly<Record<string, string | undefined>>;
}

/**
 * Read the current choice for plugin reads. The plugin host checks confinement when it opens a reader. Polling
 * an empty queue should only read settings: a sandbox trial here would start every worker's installer before any
 * worker had claimed a job.
 */
export function readIsolationNow(
  env: Readonly<Record<string, string | undefined>>, onProblem?: (message: string) => void,
): boolean {
  try {
    return env['MADARCH_PLUGIN_SANDBOX'] === 'off' || readPluginsUnconfined(env) === true;
  } catch (error) {
    onProblem?.(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** How long the role has to give its stores up once the process that started it is gone: within this, its servers stop. */
const ENDING_MS = 1_600;

/** How often the process that started the role is looked for: often enough to end inside a second, cheap enough to keep. */
const PARENT_CHECK_MS = 50;

/** How often a watched store's fill-run queue is swept for a claim whose process died (ALX-2024). */
const SWEEP_EVERY_MS = 10_000;

/** Failed opens can start and stop PostgreSQL: retry each store separately, with pauses capped at five seconds. */
const OPEN_RETRY_MS = 1_000;
export const MAX_OPEN_RETRY_MS = 5_000;

/** The next pause after a failed open, doubled until it reaches the ceiling. */
export function nextOpenRetryDelay(previous?: number): number {
  return Math.min(MAX_OPEN_RETRY_MS, (previous ?? OPEN_RETRY_MS / 2) * 2);
}

/** Report to the supervising API when a future restart can leave this role in charge of the run. */
function reportAgentClaim(active: boolean): void {
  if (!process.connected) return;
  try { process.send?.({ agentClaim: active }); } catch { /* an exited server no longer receives IPC */ }
}

/** Whether a process is still there: one this process may not signal counts as there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What one run of the role holds: every store it opened, and the fill under way, so the end can give them up. */
interface RoleState {
  readonly owners: Set<StoreOwner>;
  /** The queues this role opened, by store: each is stopped before the owner under it closes (madarch-8bdc.13's crash). */
  readonly queues: Map<string, Awaited<ReturnType<typeof openFillRunQueue>>>;
  /** The database folders this role opened (`<store>/graph`), so the end stops each store's server even unopened. */
  readonly databaseFolders: Set<string>;
  running?: Awaited<ReturnType<typeof startKnowledgeFill>>;
  ending: boolean;
  keepClaim: boolean;
  draining: boolean;
}

/**
 * Stops the queues one role opened, each before the owner under it closes: a live queue asks its owner for a statement on
 * its own timer (pg-boss's registration pass), and an owner that closed under it throws into whatever the process is doing
 * then — in a test run, another file's case (`the database owner "…" is closed`), and in a server, an unhandled error.
 */
async function stopQueues(state: RoleState): Promise<void> {
  for (const [storeFolder, queue] of [...state.queues]) {
    state.queues.delete(storeFolder);
    await queue.stop().catch(() => undefined);
  }
}

/**
 * Runs the role until the process ends: every watched store is asked for a job in turn, and a job is run at once and
 * settled — completed when the fill ended, failed (the queue retries it once) when it did not.
 *
 * An API-started role checks its parent during work as well as between claims. If an agent started, this worker
 * keeps its claim and the agent's tools until settlement. A replacement API can read and control that same run
 * through the store while this worker drains.
 */
export async function runFillRole(options: FillRoleOptions): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const watched = new Map<string, Watched>();
  const openingErrors = new Map<string, string>();
  const openingRetries = new Map<string, { delay: number; after: number }>();
  /** When each store's fill-run queue was last swept for claims nothing holds. */
  const lastSweep = new Map<string, number>();
  const state: RoleState = { owners: new Set(), queues: new Map(), databaseFolders: new Set(), ending: false, keepClaim: false, draining: false };
  const closeReadSessions = options.closeReadSessions ?? closeFileTextSessions;
  const env = options.env ?? process.env;
  const settingsEnv = options.settingsEnv ?? env;
  /** The last isolation problem said aloud: a pass repeats it every 250 ms, and the log wants it once. */
  let isolationSaid: string | undefined;
  /**
   * The role reads a file's text and builds a pinned text revision through the same plugin host the fills use, so it
   * runs its reads the way this machine and its person chose for plugins — read again at every pass, because the person
   * changes that choice on the preparation page while the role runs (ALX-3285).
   */
  const isolationForPass = (): boolean => readIsolationNow(settingsEnv, (message) => {
    if (isolationSaid === message) return;
    isolationSaid = message;
    log(`madarch fill: ${message}; reads through the plugin host stay confined until it can be read`);
  });
  /**
   * Ends the file-read sessions within the same budget the stores get: a plugin session that never closes would keep the
   * role, and with it the store's PostgreSQL server, alive for as long as its process lives (madarch-8bdc.12), so the
   * ending path waits for the close no longer than it waits for a store's own close (`ENDING_MS`).
   */
  const closeReadSessionsInTime = async (): Promise<void> => {
    await Promise.race([closeReadSessions().catch(() => undefined), Bun.sleep(ENDING_MS / 2)]);
  };
  /** Ends the role now: what it opened is given up, so the last close of a store stops its server. */
  const end = async (exitCode = 0): Promise<void> => {
    if (state.ending || state.draining) return;
    if (state.keepClaim) {
      state.draining = true;
      reportAgentClaim(true);
      log('madarch fill: the API server ended; the current agent run keeps its claim until settlement');
      return;
    }
    state.ending = true;
    // The API allows an ordinary fill role 300 ms to stop before sending SIGKILL (src/server/http.ts). Start the
    // stores' stop request immediately so an open file-read session cannot outlast the process that holds its store.
    const deadline = Date.now() + ENDING_MS;
    // Nothing is started from here on: the start of a server is synchronous, and the stop below may not wait for one.
    refuseStarts();
    withoutSignals();
    log('madarch fill: the process that started this role is gone, so the role ends and gives its stores up');
    // The sessions close beside the stores' stop, never before it: each has its own bound, and one that hangs must not
    // hold the other up (a `SIGKILL` 300 ms later would leave the store's server behind).
    const sessionsClosed = closeReadSessionsInTime();
    // Queues stop without holding up exit. Normal owner/run closes can enter the synchronous graceful server stop,
    // so the process-exit path uses only force shutdown below; giveUp keeps normal close behavior.
    void stopQueues(state);
    state.running = undefined;
    const cleanup = (async () => {
      // The database folder the role opened for each store — `<store>/graph` — and the ones it had not opened yet: a
      // role killed before its first pass found the store still has a server to stop, and the server's own use of it
      // died with the server.
      const databases = new Set<string>([...state.databaseFolders, ...storeFoldersOf(options.knowledgeRoot).map((folder) => join(folder, 'graph'))]);
      // Each server gets its stop request now: one store's shutdown checkpoint must not keep another store running
      // until the role's deadline exits the process.
      await Promise.all([...databases].map(async (database) => await stopStoreForExit(database, { force: true })));
    })();
    if (process.platform === 'win32') await Promise.all([cleanup, sessionsClosed]);
    else await Promise.race([Promise.all([cleanup, sessionsClosed]), Bun.sleep(Math.max(0, deadline - Date.now()))]);
    process.exit(exitCode);
  };
  const watcher = options.parentPid === undefined ? undefined : setInterval(() => {
    if ((process.platform !== 'win32' && process.ppid !== options.parentPid) || !alive(options.parentPid!)) void end();
  }, PARENT_CHECK_MS);
  watcher?.unref?.();
  // A role asked to stop (the server that started it stops it with SIGTERM, the way `madarch start` does) gives its stores
  // up as it does when its parent is gone: a killed role must not leave a store's PostgreSQL server running either.
  const signals: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];
  const onSignal = (signal: NodeJS.Signals): void => { void end(signal === 'SIGINT' ? 130 : 143); };
  for (const signal of signals) process.on(signal, onSignal);
  const onMessage = (message: unknown): void => { if (message === 'shutdown-api') void end(); };
  const onDisconnect = (): void => { void end(); };
  if (options.parentPid !== undefined) {
    process.on('message', onMessage);
    process.on('disconnect', onDisconnect);
  }
  const withoutSignals = (): void => {
    for (const signal of signals) process.off(signal, onSignal);
    process.off('message', onMessage);
    process.off('disconnect', onDisconnect);
  };
  /**
   * Gives the stores up when the role ends by saying so (`idle`, or a signal of the caller's): a role that ends must not
   * leave a store's PostgreSQL server running with nothing to serve it, which is what the parent's death must not either
   * (madarch-8bdc.12).
   */
  const giveUp = async (): Promise<void> => {
    if (watcher !== undefined) clearInterval(watcher);
    withoutSignals();
    // The same order as `end`: the sessions close beside the stores' stop, each under its own bound.
    const sessionsClosed = closeReadSessionsInTime();
    await stopQueues(state);
    for (const owner of [...state.owners]) {
      if (process.platform === 'win32') await owner.close();
      else await Promise.race([owner.close().catch(() => undefined), Bun.sleep(ENDING_MS / 2)]);
      state.owners.delete(owner);
    }
    // Every store this role opened, and the ones it had not opened yet: the last close of a server is the one that stops it,
    // and a store the role never reached still has one (madarch-8bdc.12).
    for (const folder of new Set([...state.databaseFolders, ...storeFoldersOf(options.knowledgeRoot).map((store) => join(store, 'graph'))])) {
      if (process.platform === 'win32') await stopStoreForExit(folder);
      else await Promise.race([stopStoreForExit(folder), Bun.sleep(ENDING_MS / 2)]);
    }
    await sessionsClosed;
  };
  try {
    for (;;) {
      if (state.ending) return 0;
      if (state.draining || options.idle?.() === true) {
        await giveUp();
        return 0;
      }
      for (const storeFolder of storeFoldersOf(options.knowledgeRoot)) {
        if (state.ending || state.draining) break;
        let held = watched.get(storeFolder);
        if (held === undefined) {
          if (performance.now() < (openingRetries.get(storeFolder)?.after ?? 0)) continue;
          let owner: StoreOwner | undefined;
          try {
            owner = await options.openStore(join(storeFolder, 'graph'));
            state.owners.add(owner);
            state.databaseFolders.add(join(storeFolder, 'graph'));
            await owner.ready;
            held = { storeFolder, owner, queue: await openFillRunQueue(owner) };
            await declareFileTextQueue(held.queue);
            await declarePinnedTextIndexQueue(held.queue);
            state.queues.set(storeFolder, held.queue);
            watched.set(storeFolder, held);
            openingErrors.delete(storeFolder);
            openingRetries.delete(storeFolder);
          } catch (error) {
            if (owner !== undefined) {
              await owner.close().catch(() => undefined);
              state.owners.delete(owner);
            }
            const delay = nextOpenRetryDelay(openingRetries.get(storeFolder)?.delay);
            openingRetries.set(storeFolder, { delay, after: performance.now() + delay });
            const message = error instanceof Error ? error.message : String(error);
            if (openingErrors.get(storeFolder) !== message) {
              openingErrors.set(storeFolder, message);
              log(`madarch fill: the store ${storeFolder} could not be opened: ${message}`);
            }
            continue;
          }
        }
        // A file's text waits on this process, not on a fill (madarch-u3vw.16): the pages' requests are answered between
        // fills, through the same plugin read the agent's file reads use. The machine's isolation is read for this pass.
        const unconfined = isolationForPass();
        await serveFileTexts(held.queue, held.owner, { store: held.storeFolder, unconfined }).catch((error: unknown) => {
          log(`madarch fill: the store ${storeFolder} could not answer a file read: ${error instanceof Error ? error.message : String(error)}`);
        });
        await buildPinnedText(held, unconfined, log);
        // A claim whose process died is swept here, and the queue then hands the run to this role's next attempt: a
        // `fill-runs` queue with no supervisor of its own would otherwise hold the product's singleton for the whole lease
        // (ALX-2024).
        const swept = lastSweep.get(storeFolder) ?? 0;
        if (performance.now() - swept >= SWEEP_EVERY_MS) {
          lastSweep.set(storeFolder, performance.now());
          await held.queue.recover(FILL_RUN_QUEUE).catch((error: unknown) => {
            log(`madarch fill: the queue of ${storeFolder} could not be swept: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        const job = await claimFillRun(held.queue).catch((error: unknown) => {
          log(`madarch fill: the queue of ${storeFolder} could not be claimed: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        });
        if (job === null) continue;
        // One job never ends the role: an unexpected error — a store that closed under the run, a statement the queue
        // refused — is said aloud and the role asks for the next job (ALX-2077). A claim that lapsed is not an error at
        // all: `runOne` handles it as the normal outcome it is, and never throws on it.
        await withSpan('fill.role.run', { 'madarch.product': job.data.product, 'madarch.run': job.data.runId }, async () => {
          let running = true;
          const indexing = (async () => {
            while (running) {
              await Bun.sleep(250);
              if (running) {
                const unconfined = isolationForPass();
                await serveFileTexts(held.queue, held.owner, { store: held.storeFolder, unconfined }).catch((error: unknown) => {
                  log(`madarch fill: the store ${held.storeFolder} could not answer a file read: ${error instanceof Error ? error.message : String(error)}`);
                });
                await buildPinnedText(held, unconfined, log);
              }
            }
          })();
          try {
            await runOne(options, state, held, job, log);
          } catch (error) {
            log(`madarch fill: the ${job.data.product} run ${job.data.runId} could not be settled: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            running = false;
            await indexing;
          }
        });
      }
      await Bun.sleep(250);
    }
  } finally {
    // A role that ends, however it ends, leaves no signal handler behind for the process it shares.
    withoutSignals();
  }
}

/** Keep serving lazy index requests while a live fill can ask for them. */
async function buildPinnedText(held: Watched, unconfined: boolean, log: (line: string) => void): Promise<void> {
  const now = performance.now();
  if (now >= (held.nextIndexSweep ?? 0)) {
    held.nextIndexSweep = now + SWEEP_EVERY_MS;
    await held.queue.recover(PINNED_TEXT_QUEUE).catch((error: unknown) => {
      log(`madarch fill: the store ${held.storeFolder} could not recover pinned text jobs: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  let publication: ReturnType<typeof readPublishedManifest> | undefined;
  await servePinnedTextIndexes(held.queue, held.owner, {
    // One pass reads for a short while and yields: a file's text waits on this role, and its page allows 30 s.
    yieldAfterMs: 10_000,
    readBlob: async ask => {
      const manifest = await (publication ??= readPublishedManifest(held.owner));
      return await readBlobThroughPlugin({
      product: ask.product, plugin: ask.plugin, repository: ask.repository, root: ask.root, blob: ask.blob,
      ...(ask.from === undefined ? {} : { from: ask.from }),
      ...(ask.fromColumn === undefined ? {} : { fromColumn: ask.fromColumn }),
      }, { store: held.storeFolder, unconfined, ...(manifest === undefined ? {} : { manifest }) });
    },
    log: line => log(`madarch fill: ${line}`),
  }).catch((error: unknown) => {
    log(`madarch fill: the store ${held.storeFolder} could not build a pinned text revision: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** The store's fill state as the run's rows are written through it, with the contract the store's manifest publishes. */
async function fillDatabaseOf(store: StoreOwner): Promise<FillStateDatabase> {
  const manifest = await store.run(tx => readPublishedManifest(tx));
  return { transaction: store.transaction.bind(store), graphContract: withAssertionContract(withManifestContract(manifest === undefined ? EMPTY_CONTRACT : graphContractOf(manifest))) };
}

/**
 * Ends a run whose queue attempts are spent: the last attempt leaves it standing for no one, so it releases the units it
 * left and the chain it held before its end is written, and the api that pressed the fill answers instead of waiting for
 * an end no process will write (ALX-2024).
 */
async function endExhausted(held: Watched, job: NonNullable<Awaited<ReturnType<typeof claimFillRun>>>, message: string): Promise<void> {
  const data = job.data;
  const database = await fillDatabaseOf(held.owner);
  const read = readProductLocation(data.product);
  const cleanup: RunCleanupContext = { database, product: read.ok ? read.product.name : data.product, clock: Date.now };
  if (await failRequestedFill(database, data.runId, message)) return;
  await failAndSettleRun(cleanup, { runId: data.runId, detail: message });
}

/**
 * Runs one claimed fill while this attempt owns the `fill-runs` job it was handed (ALX-2077). Its heartbeat is the
 * attempt's own and spans everything the attempt does with the job — the store's open, the run, the cleanup a failed run
 * leaves, the end's publication and the queue's settlement — so the 30 s a claim lives without a touch never runs out
 * under a cleanup the job's next attempt would then be handed (measured on the ALX-1717 stand: the heartbeat stopped with
 * `service.run`, the cleanup took longer than 30 s, and the sweep gave the job to an attempt the stale one then wrote
 * under). A role that had no claim of its own, or a direct `startKnowledgeFill` caller, keeps the run's own heartbeat
 * (`beginRunHeartbeat`, `src/fill/orchestrator.ts`).
 */
async function runOne(options: FillRoleOptions, state: RoleState, held: Watched, job: NonNullable<Awaited<ReturnType<typeof claimFillRun>>>, log: (line: string) => void): Promise<void> {
  const heartbeat = startClaimHeartbeat(held.queue, job);
  try {
    await runClaimedFill(options, state, held, job, log);
  } finally {
    // Nothing touches a job this attempt settled: the beat stops before the loop asks for the next one.
    await heartbeat.stop();
    if (state.keepClaim) reportAgentClaim(false);
    state.keepClaim = false;
  }
}

/** One claimed fill's own work: a fresh owner of the store (the run closes it with itself) and the pins the run's own end writes. */
async function runClaimedFill(options: FillRoleOptions, state: RoleState, held: Watched, job: NonNullable<Awaited<ReturnType<typeof claimFillRun>>>, log: (line: string) => void): Promise<void> {
  const data = job.data;
  const eligible = (tx: OuterTransaction): Promise<boolean> => held.queue.fence(job, tx);
  const metadata = async (store: StoreOwner): Promise<FillStateDatabase> => await fillDatabaseOf(store);
  const lapsed = (): void => log(`madarch fill: ${data.product} run ${data.runId} is another attempt's now: nothing was settled`);
  // A retry may arrive after the cancellation intent, after the cancelled state but before its end, or after a pause
  // published its end while a newer stop was waiting. Resolve all three before opening the service or acknowledging.
  const settleStopped = async (): Promise<boolean> => {
    const stored = await readRun(held.owner, data.runId);
    if (stored === null) return false;
    const saved = await peekRunControl(held.owner, data.runId);
    if (stored.state !== 'cancelling' && stored.state !== 'cancelled' &&
      !(saved === 'stop' && ['created', 'planning', 'running', 'pausing', 'paused'].includes(stored.state))) return false;
    const database = await metadata(held.owner);
    const read = readProductLocation(data.product);
    const cleanup: RunCleanupContext = { database, product: read.ok ? read.product.name : data.product, clock: Date.now };
    const cancelled = await cancelRun({ ...cleanup, authority: new Map(), sink: undefined, operations: { setRunState: async (id, state, tx) => await setProductOperationRunState(held.owner, database.graphContract, id, state, tx) } }, { runId: data.runId, cause: 'the person stopped the run', eligible });
    if (cancelled.lapsed) { lapsed(); return true; }
    if (cancelled.run.state !== 'cancelled') {
      const message = `the run ${data.runId} did not reach cancelled: it stands ${cancelled.run.state}`;
      const settled = await settleFillRun(held.owner, held.queue, job, { ok: false, message });
      if (settled === 'lapsed') lapsed();
      if (settled === 'failed') await endExhausted(held, job, message);
      return true;
    }
    const written = await writeCancelledEndIfUnfinished(database, { runId: data.runId, state: 'cancelled', message: 'the run was stopped' }, eligible);
    if (!written) {
      const end = await readFillEnd(held.owner, data.runId);
      if (end === null || end.state === 'paused') { lapsed(); return true; }
    }
    await clearRunControl(database, data.runId, 'stop', eligible);
    if (await settleFillRun(held.owner, held.queue, job, { ok: true }) === 'lapsed') lapsed();
    else log(`madarch fill: ${data.product} run ${data.runId} ended cancelled: the person stopped it`);
    return true;
  };
  const savedEnd = await readFillEnd(held.owner, data.runId);
  // A terminal end that is not paused is already the answer, even if a stop arrived too late to take effect. A paused end
  // is the answer of a run that is done for now, and the job that carries it on — a resume — is the one attempt that
  // replaces it (owner's decision, 2026-11-30).
  if ((savedEnd === null || savedEnd.state === 'paused') && await settleStopped()) return;
  if (savedEnd !== null && !(savedEnd.state === 'paused' && data.resume !== undefined)) {
    if (await settleFillRun(held.owner, held.queue, job, { ok: true }) === 'lapsed') lapsed();
    return;
  }
  const productFolder = data.product;
  const stored = data.confirmed === true ? await readRun(held.owner, data.runId) : null;
  const read = stored === null ? readProductLocation(productFolder) : undefined;
  if (read?.ok === false) {
    // The run's end is written even when no run started (madarch-8bdc.9): the api role that pressed the fill answers
    // `failed` with this message, where a missing end would leave it saying `running` for ever. An attempt that no longer
    // holds the job writes none of it: the end is the job's new holder's answer (ALX-2077).
    const message = `${read.file}:${read.line}: ${read.message}`;
    await writeFillEndIfAbsent(await metadata(held.owner), { runId: data.runId, state: 'failed', message }, eligible);
    await settleFillRun(held.owner, held.queue, job, { ok: false, message });
    return;
  }
  const admission = stored?.admission;
  if (data.confirmed === true && admission === undefined) {
    const message = new FillPlanChanged('The run has no saved admission snapshot.').message;
    const database = await metadata(held.owner);
    await failAndSettleRun({ database, product: stored?.product ?? (read?.ok ? read.product.name : data.product), clock: Date.now }, {
      runId: data.runId, cause: 'initialization-failed', detail: message, eligible,
    });
    await settleFillRun(held.owner, held.queue, job, { ok: true });
    return;
  }
  let owner: StoreOwner;
  try {
    owner = await options.openStore(join(held.storeFolder, 'graph'));
    state.owners.add(owner);
    state.databaseFolders.add(join(held.storeFolder, 'graph'));
    await owner.ready;
  } catch (error) {
    const message = `the store ${held.storeFolder} could not be opened: ${error instanceof Error ? error.message : String(error)}`;
    const settled = await settleFillRun(held.owner, held.queue, job, { ok: false, message });
    if (settled === 'failed') await endExhausted(held, job, message).catch(() => undefined);
    return;
  }
  let run: Awaited<ReturnType<typeof startKnowledgeFill>> | undefined;
  try {
    run = await startKnowledgeFill({
      productFolder,
      storeFolder: held.storeFolder,
      runId: data.runId,
      ...(data.manifestPoint === undefined ? {} : { manifestPoint: data.manifestPoint }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.settingsEnv === undefined ? {} : { settingsEnv: options.settingsEnv }),
      ...(admission === undefined ? {} : { admission }),
      // The claimed job is the run's own lock: the fill heartbeats it, and the run is recoverable when this
      // process ends without settling it (decision 0039, item 12).
      claim: { queueService: held.queue, queue: FILL_RUN_QUEUE, job },
      onAgentTurn: () => {
        if (state.keepClaim) return;
        state.keepClaim = true;
        reportAgentClaim(true);
      },
      ...(data.agent === undefined ? {} : { pluginAgent: data.agent === null ? null : pluginAgentOptions(data.agent, process.env, join(held.storeFolder, 'agent-runs'), { ...(data.model === undefined ? {} : { model: data.model }), ...(data.reasoning === undefined ? {} : { reasoning: data.reasoning }) }) }),
      tokenCap: data.tokenCap,
      // The press's own bounds (madarch-huq3.2): the units this run may plan and the attempts one generation gets.
      maxUnits: data.maxUnits,
      retries: data.retries,
      database: owner,
      prepareContract: async (contract, plugins) => await requestStorePreparation(join(held.storeFolder, 'graph'), contract, plugins),
      // The language the press named, as `madarch fill start --language` names it: a run that asks for another language
      // translates the pages it writes (madarch-8bdc.12).
      language: data.language,
      // The entities the press asked for (madarch-stm0.6): the catalogue's selection, its dependencies added, in order.
      targets: data.targets,
      // A paused run this job continues (owner's decision, 2026-11-30): the same run, the budget the person added, and the
      // scope it did not finish planned again.
      ...(data.resume === undefined ? {} : { resume: data.resume }),
    });
    state.running = run;
    // A person's pause or stop is written to the store by the api role and taken here, on the run's own state machine.
    const done = run.done;
    let finished = false;
    void done.then(() => { finished = true; }, () => { finished = true; });
    while (!finished) {
      await Bun.sleep(250);
      if (finished) break;
      // The press is read without taking it and cleared only once the run has taken it: a stop written before this run's
      // service was ready waits for the next poll instead of being lost (ALX-2172).
      await takeRunControl(
        run,
        async () => await peekRunControl(held.owner, data.runId),
        async (action) => await clearRunControl(await metadata(held.owner), data.runId, action, eligible),
      );
    }
    const result = await done;
    await run.close();
    run = undefined;
    state.running = undefined;
    // The run's end is the answer the press waits on, so only an attempt that published one acknowledges its job as done:
    // a job settled done is never handed out again, and a press whose job was acknowledged without an end waits for ever
    // (ALX-2026 finding 5). An attempt that gave up leaves its job to the queue's next try, and the last one ends the run it
    // leaves behind; an attempt that published an end of its own is that run's answer, and its job settles done. A claim that
    // lapsed belongs to whoever holds it now, so this attempt settles nothing at all — it neither masks the end another
    // attempt writes nor takes the job from it (ALX-2024).
    if (result.code === 'fill-orchestrator/claim-lapsed') {
      log(`madarch fill: ${data.product} run ${data.runId} is another attempt's now: nothing was settled`);
      return;
    }
    const end = await readFillEnd(held.owner, data.runId);
    if ((end === null || end.state === 'paused') && await settleStopped()) return;
    const ended = end !== null;
    const outcome = result.retryable === true || !ended ? { ok: false, ...(result.message === undefined ? {} : { message: result.message }) } : { ok: true };
    const settled = await settleFillRun(held.owner, held.queue, job, outcome);
    // A claim that lapsed settles nothing: the job, the run and its end are the attempt that holds it now (ALX-2077).
    if (settled === 'lapsed') {
      log(`madarch fill: ${data.product} run ${data.runId} is another attempt's now: nothing was settled`);
      return;
    }
    if (settled === 'failed') await endExhausted(held, job, result.message ?? `the fill of ${data.product} ended without an answer`).catch(() => undefined);
    log(`madarch fill: ${data.product} run ${data.runId} ${result.ok ? 'filled' : `failed: ${result.message ?? ''}`}`);
  } catch (error) {
    await run?.close().catch(() => undefined);
    await owner.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    const settled = await settleFillRun(held.owner, held.queue, job, { ok: false, message });
    if (settled === 'failed') await endExhausted(held, job, message).catch(() => undefined);
  }
}

/** Every store folder under the knowledge root that holds a graph database. */
function storeFoldersOf(knowledgeRoot: string): string[] {
  let names: string[];
  try {
    names = withSpanSync('fs.readdir', { 'file.path': knowledgeRoot }, (span) => { const held = readdirSync(knowledgeRoot); span.setAttribute('file.entries', held.length); return held; }).sort();
  } catch {
    return [];
  }
  return names.map((name) => join(knowledgeRoot, name)).filter((folder) => existsSync(join(folder, 'graph')));
}
