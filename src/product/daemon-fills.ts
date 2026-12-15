import { startupBegin } from '../obs/log.js';
/** Store and fill services held by the products-home daemon. */
import { withSpanSync, withSpan } from '../obs/trace.js';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { requestStorePreparation } from './store-preparation.js';
import { EMPTY_CONTRACT, type GraphContract } from '../graph/contract.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from './store.js';
import { readProductLocation } from './manifest.js';
import { openFillDatabase, fillProgressOf, type FillActivity, type FillOrchestratorService, type FillProduct, type FillProgressAnswer, type FillRunControl, type FillRunControlAnswer, type FillRunRequest, type FillRunResult, type RefusedFillRun } from '../fill/orchestrator-host.js';
import { failAndSettleRun, RUN_ORPHAN_AFTER_MS, type RunStatus } from '../fill/orchestrator.js';
import { isFinalRunState, isFinalUnitState } from '../fill/fsm.js';
import { openRunOwnership } from '../fill/run-jobs.js';
import { readLiveRun, readRunIn, readRunUnitsIn, type FillStateDatabase } from '../graph/fill-state.js';
import { withManifestContract } from '../graph/manifest-contract.js';
import { readPublishedManifest, type ValidatedManifests } from '../graph/manifest-publication.js';
import type { ChangeListener } from '../graph/change-notifications.js';
import { constitutionBindings } from '../graph/constitution-bindings.js';
import { instructionKindsInclude } from '../graph/constitution.js';
import { clearAgentInstructions, watchAgentInstructions } from './agent-instructions.js';
import { fillIsolation } from '../plugin/sandbox-probe.js';
import { settingsEnvForProductsHome } from './home.js';

export interface DaemonFills {
  /** Publishes validated metadata without starting a fill. */
  publishManifests(validated: ValidatedManifests, signal?: AbortSignal, wikiOrigin?: string): Promise<void>;
  /** Runs one product's fill through `runFill` and answers what the host answered. */
  run(request: FillRunRequest): Promise<FillRunResult | RefusedFillRun>;
  /** One run's status, or null when the store holds no such run. */
  status(request: { readonly product: FillProduct; readonly runId: string }): Promise<RunStatus | null>;
  /** The product's newest run as the fill progress reads it, or null when it never ran. */
  progress(folder: string): Promise<FillProgressAnswer | null>;
  /** Whether this product completed a successful fill; catalogue publication is not a fill. */
  filled(folder: string): Promise<boolean>;
  publishedRepositories(folder: string): Promise<readonly { readonly name: string; readonly branch?: string }[]>;
  /** Whether a product fills now, read from its store's chain (asked before an update is started). */
  activity(request: { readonly product: FillProduct }): Promise<FillActivity>;
  directFillRunId(productFolder: string): string | undefined;
  /** A person's pause or stop of one run, or null when the store holds no such run. */
  control(request: { readonly productFolder: string; readonly runId: string; readonly action: FillRunControl; readonly product?: string }): Promise<FillRunControlAnswer | null>;
  /** Stops the kept services and closes the stores; safe to call twice. */
  stop(): Promise<void>;
}

/** One store the daemon holds: its owner, the service of the newest run of it, and whether a run is working it. */
interface HeldStore {
  readonly storeFolder: string;
  readonly owner: Awaited<ReturnType<typeof openFillDatabase>>;
  fillState: FillStateDatabase;
  instructions?: { readonly folder: string; kinds: ReadonlySet<string>; readonly listener: Promise<ChangeListener> };
  service?: FillOrchestratorService;
  /** True while one of this store's runs is in flight: the store's fill is one run at a time. */
  runningRunId?: string;
}

/**
 * The fills the background server owns: one store per product, and every run through `runFill`
 * over that store's owner (decision 0027's one owner per store, one writer). Nothing is opened
 * before a run is asked for or a run record is read, so a server that serves wikis pays nothing
 * for a fill nobody started.
 */
export function daemonFills(home: string, options: { readonly log?: (line: string) => void; readonly unconfined?: boolean } = {}): DaemonFills {
  const knowledgeRoot = knowledgeRootOf(home);
  const stores = new Map<string, HeldStore>();
  /**
   * The one opening of each store. Two simultaneous first requests for one product — a person's press and the
   * update watch, say — must open one owner of the store, not two: one promise per store answers both, and the
   * second request waits for it rather than opening a second connection (madarch-8bdc.2.5, item 4c).
   */
  const opening = new Map<string, Promise<HeldStore>>();
  const failedOpeningOwners = new Set<Awaited<ReturnType<typeof openFillDatabase>>>();
  let stopped = false;
  let stopPromise: Promise<void> | undefined;
  const publications = new Set<Promise<void>>();
  const publicationAbort = new AbortController();
  const ensureRunning = (): void => {
    if (stopped) throw new Error(`${import.meta.path}:64: the daemon fills have stopped`);
  };
  /** The store of one product, by the one function every caller resolves it with. */
  const storeFolderOfProduct = (productFolder: string): string => productStoreFolder(productFolder, knowledgeRoot);
  /** Opens one store's owner, or answers the opening already under way for it: one owner per store, whichever asks. */
  const openStore = async (storeFolder: string): Promise<HeldStore> => {
    ensureRunning();
    const held = stores.get(storeFolder);
    if (held !== undefined) return held;
    const pending = opening.get(storeFolder);
    if (pending !== undefined) return await pending;
    const made = (async (): Promise<HeldStore> => {
      withSpanSync('fs.mkdir', { 'file.path': dirname(storeDatabasePath(storeFolder)) }, () => mkdirSync(dirname(storeDatabasePath(storeFolder)), { recursive: true }));
      await requestStorePreparation(storeDatabasePath(storeFolder));
      ensureRunning();
      const owner = await openFillDatabase(storeDatabasePath(storeFolder));
      let contract: GraphContract;
      try {
        await owner.ready;
        ensureRunning();
        const manifest = await readPublishedManifest(owner);
        contract = withManifestContract(manifest === undefined ? EMPTY_CONTRACT : graphContractOf(manifest));
        ensureRunning();
      } catch (error) {
        try { await owner.close(); }
        catch (closeError) {
          failedOpeningOwners.add(owner);
          throw closeError;
        }
        throw error;
      }
      const one: HeldStore = { storeFolder, owner, fillState: { transaction: owner.transaction.bind(owner), graphContract: contract } };
      stores.set(storeFolder, one);
      return one;
    })();
    opening.set(storeFolder, made);
    try {
      return await made;
    } finally {
      if (opening.get(storeFolder) === made) opening.delete(storeFolder);
    }
  };
  /** The store, when it stands or is being opened: a read never creates one, so a never-filled product reads empty. */
  const opened = async (productFolder: string): Promise<HeldStore | undefined> => {
    if (stopped) throw new Error("the daemon's fills were stopped, so they read no store (src/product/daemon.ts)");
    const storeFolder = storeFolderOfProduct(productFolder);
    if (!existsSync(storeDatabasePath(storeFolder)) && !opening.has(storeFolder)) return undefined;
    return await openStore(storeFolder);
  };
  /** The store a run writes: opened here, because a run writes what a read may not create. */
  const store = async (productFolder: string): Promise<HeldStore> => {
    if (stopped) throw new Error("the daemon's fills were stopped, so a run opens no store (src/product/daemon.ts)");
    return await openStore(storeFolderOfProduct(productFolder));
  };
  const withService = async <T>(productFolder: string, work: (service: FillOrchestratorService) => Promise<T>): Promise<T | undefined> => {
    const held = await opened(productFolder);
    if (held?.service === undefined) return undefined;
    return await work(held.service);
  };
  /** The startup watch and the chain reader both revisit interrupted runs, even if no new fill is asked for. */
  const recoverPlanning = async (held: HeldStore, product: FillProduct): Promise<void> => {
    if (held.runningRunId !== undefined) return;
    const run = await readLiveRun(held.fillState, product.name);
    const cutoff = Date.now() - RUN_ORPHAN_AFTER_MS;
    if (run === null || isFinalRunState(run.state) || run.state === 'paused' || run.updatedAt > cutoff) return;
    const ownership = await openRunOwnership(held.owner, product.folder);
    if (ownership === null) return;
    try {
      await failAndSettleRun({ database: held.fillState, product: product.name, clock: Date.now }, {
        runId: run.runId,
        detail: 'the process that ran it ended',
        eligible: async tx => {
          if (held.runningRunId !== undefined) return false;
          const current = await readRunIn(tx, run.runId);
          if (current === null || isFinalRunState(current.state) || current.state === 'paused' || current.updatedAt > cutoff) return false;
          const units = await readRunUnitsIn(tx, run.runId);
          if (units.some(unit => unit.updatedAt > cutoff)) return false;
          const unitIds = units.filter(unit => !isFinalUnitState(unit.state)).map(unit => unit.unitId);
          return (await ownership.stateIn(tx, run.runId, unitIds)) !== 'unfinished';
        },
      });
    } finally {
      await ownership.close();
    }
  };
  /** One run of one held store: the previous run's service stops, the fill runs, and a success finishes the store. */
  const runInStore = async (held: HeldStore, request: FillRunRequest, unconfined: boolean): Promise<FillRunResult | RefusedFillRun> => {
    // The next run of this store replaces the service the last one left: one service over the store's one owner.
    if (held.service !== undefined) {
      const previous = held.service;
      held.service = undefined;
      await previous.stop();
    }
    const { runFill } = await import('../fill/run.js');
    const { configuredPluginAgent } = await import('../knowledge/agents.js');
    const pluginAgent = configuredPluginAgent(held.storeFolder, process.env);
    const result = await runFill({
      product: request.product.folder,
      database: held.owner,
      prepareContract: async (contract, plugins) => {
        await requestStorePreparation(storeDatabasePath(held.storeFolder), contract, plugins);
        held.fillState = { transaction: held.owner.transaction.bind(held.owner), graphContract: withManifestContract(contract) };
      },
      runId: request.runId,
      home: held.storeFolder,
      store: held.storeFolder,
      keepService: true,
      ...(pluginAgent === undefined ? {} : { pluginAgent }),
      ...(unconfined ? { unconfined: true } : {}),
      ...(request.workers === undefined ? {} : { workers: request.workers }),
      ...(request.maxPasses === undefined ? {} : { maxPasses: request.maxPasses }),
      ...(options.log === undefined ? {} : { log: options.log }),
      onService: (service: FillOrchestratorService) => { held.service = service; },
    });
    // A run that succeeded finishes its store the way the button does: the wiki and graph clients read the
    // store this update wrote.
    if (result.ok && result.settled && result.state === 'succeeded') {
      // The daemon's update runs finish beside a service it keeps open: the pins come first, and the statistics are
      // written beside the answer, never inside it, so the update's answer is not held behind an analyze.
      const { finishKnowledgeStore } = await import('../knowledge/fill-run.js');
      await finishKnowledgeStore(held.owner, undefined, false);
      void held.owner.run(async (tx: { query: (text: string, params?: readonly unknown[]) => Promise<unknown> }) => await withSpan('db.query', { 'db.system': 'postgres', 'db.sql.bytes': Buffer.byteLength('ANALYZE') }, async () => await tx.query('ANALYZE'))).catch(() => undefined);
    }
    return result;
  };
  return {
    directFillRunId(productFolder) { return stores.get(storeFolderOfProduct(productFolder))?.runningRunId; },
    publishManifests(validated: ValidatedManifests, requestedSignal?: AbortSignal, wikiOrigin?: string): Promise<void> {
      const signal = requestedSignal === undefined ? publicationAbort.signal : AbortSignal.any([publicationAbort.signal, requestedSignal]);
      const work = (async () => {
        signal.throwIfAborted();
        ensureRunning();
        const { createOrchestratorSchema } = await import('../graph/fill-orchestration.js');
        const { createOneGraphSchema } = await import('../graph/one-graph.js');
        const { publishValidatedManifests, publicationDatabaseOwner } = await import('../graph/manifest-publication.js');
        signal.throwIfAborted();
        const folder = storeFolderOfProduct(validated.folder);
        const declared = graphContractOf(validated.manifest);
        const contract = withManifestContract(declared);
        const installations = validated.manifest.pluginLocks?.map(({ id, version }) => ({ id, version }));
        await requestStorePreparation(storeDatabasePath(folder), declared, installations);
        signal.throwIfAborted();
        const held = await store(validated.folder);
        signal.throwIfAborted();
        const publishing = publicationDatabaseOwner(held.owner, signal);
        held.fillState = { transaction: held.owner.transaction.bind(held.owner), graphContract: contract };
        await createOrchestratorSchema({ transaction: publishing.transaction.bind(publishing) });
        await createOneGraphSchema(publishing, contract);
        const terminal = startupBegin('catalogue.transaction', join(storeDatabasePath(folder), 'pgdata'));
        try {
          await publishValidatedManifests(publishing, validated, contract, signal);
          terminal('ok');
        } catch (error) {
          terminal('error');
          throw error;
        }
        const bindings = constitutionBindings(validated.manifest);
        const report = options.log ?? console.error;
        if (bindings === undefined) {
          const previous = held.instructions;
          delete held.instructions;
          await (await previous?.listener)?.close();
          await clearAgentInstructions(validated.folder, storeDatabasePath(folder), report);
        } else if (held.instructions?.folder === validated.folder) {
          held.instructions.kinds = bindings.kinds;
        } else {
          try {
            await (await held.instructions?.listener)?.close();
            const listener = watchAgentInstructions(held.owner, validated.folder, storeDatabasePath(folder),
              kind => held.instructions !== undefined && instructionKindsInclude(held.instructions.kinds, kind), report, wikiOrigin);
            held.instructions = { folder: validated.folder, kinds: bindings.kinds, listener };
            await listener;
          }
          catch (error) {
            delete held.instructions;
            report(`${validated.folder}:1: could not start the agent instruction watcher: ${String(error)}`);
          }
        }
      })();
      publications.add(work);
      void work.then(() => publications.delete(work), () => publications.delete(work));
      return work;
    },
    async run(request: FillRunRequest): Promise<FillRunResult | RefusedFillRun> {
      const held = await store(request.product.folder);
      // One run of a store at a time: a second start while the first is in flight is the chain's own refusal, and it
      // must not stop the first run's service or open a second connection (madarch-8bdc.2.5, item 4c).
      if (held.runningRunId !== undefined) {
        return { ok: false, code: 'fill-orchestrator/chain-active', reason: `fill-orchestrator: the store ${held.storeFolder} is filling, and the run ${JSON.stringify(request.runId)} waits for that fill to end` };
      }
      let isolation: { readonly unconfined: boolean };
      try { isolation = options.unconfined === undefined ? await fillIsolation(process.env, settingsEnvForProductsHome(home)) : { unconfined: options.unconfined }; }
      catch (error) { return { ok: false, code: 'fill-orchestrator/sandbox', reason: (error as Error).message }; }
      held.runningRunId = request.runId;
      try {
        return await runInStore(held, request, isolation.unconfined);
      } finally {
        held.runningRunId = undefined;
      }
    },
    async status(request: { readonly product: FillProduct; readonly runId: string }): Promise<RunStatus | null> {
      const status = await withService(request.product.folder, async (service) => await service.status({ product: request.product, runId: request.runId })).catch(() => undefined);
      return status ?? null;
    },
    async progress(folder: string): Promise<FillProgressAnswer | null> {
      const held = await opened(folder);
      if (held === undefined) return null;
      if (held.service !== undefined) return await held.service.progress(folder);
      const read = readProductLocation(resolve(folder));
      if (!read.ok) throw new Error(`the fill progress of ${folder} cannot name its product: ${read.file}:${String(read.line)}: ${read.message}`);
      return await fillProgressOf(held.fillState, read.product.name);
    },
    async publishedRepositories(folder) {
      const held = await opened(folder);
      if (held === undefined) return [];
      return (await readPublishedManifest(held.owner))?.productIdentity?.repos.map(({ name, branch }) => ({ name, ...(branch === undefined ? {} : { branch }) })) ?? [];
    },
    async filled(folder: string): Promise<boolean> {
      const held = await opened(folder);
      if (held === undefined) return false;
      const read = readProductLocation(resolve(folder));
      if (!read.ok) throw new Error(`the filled state of ${folder} cannot name its product: ${read.file}:${String(read.line)}: ${read.message}`);
      await recoverPlanning(held, { name: read.product.name, folder });
      const { hasSuccessfulFill } = await import('../graph/fill-state.js');
      return await hasSuccessfulFill(held.fillState, read.product.name);
    },
    async activity(request: { readonly product: FillProduct }): Promise<FillActivity> {
      const held = await opened(request.product.folder);
      if (held === undefined) return { state: 'idle', activeRunId: null, activeRunState: null };
      await recoverPlanning(held, request.product);
      if (held.service !== undefined) return await held.service.activity({ product: request.product });
      const { readChain, readRun } = await import('../graph/fill-state.js');
      const chain = await readChain(held.fillState, request.product.name);
      if (chain === null) return { state: 'idle', activeRunId: null, activeRunState: null };
      const activeRunId = chain.context.activeRunId ?? null;
      const active = activeRunId === null ? null : await readRun(held.fillState, activeRunId);
      return { state: chain.state, activeRunId, activeRunState: active?.state ?? null };
    },
    async control(request: { readonly productFolder: string; readonly runId: string; readonly action: FillRunControl; readonly product?: string }): Promise<FillRunControlAnswer | null> {
      const answer = await withService(request.productFolder, async (service) => await service.control(request)).catch(() => undefined);
      return answer ?? null;
    },
    stop(): Promise<void> {
      if (stopPromise !== undefined) return stopPromise;
      stopped = true;
      publicationAbort.abort(new Error(`${import.meta.path}:253: the daemon is stopping; manifest publication was cancelled`));
      stopPromise = (async () => {
        await Promise.allSettled([...publications]);
        await Promise.allSettled([...opening.values()]);
        let failure: unknown;
        for (const owner of failedOpeningOwners) {
          try {
            await owner.close();
            failedOpeningOwners.delete(owner);
          } catch (error) { failure ??= error; }
        }
        for (const held of stores.values()) {
          try { await (await held.instructions?.listener)?.close(); } catch (error) { failure ??= error; }
          if (held.service !== undefined) {
            const service = held.service;
            held.service = undefined;
            try { await service.stop(); } catch (error) { failure ??= error; }
          }
          try { await held.owner.close(); } catch (error) { failure ??= error; }
        }
        stores.clear();
        if (failure !== undefined) throw failure;
      })();
      return stopPromise;
    },
  };
}

