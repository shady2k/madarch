import type { DelegatedAttribution } from '../delegated-access.js';
import { FillPlanConflict, FillPlanChanged, InvalidFillSelection, type FillAdmission, type FillAdmissionSettings } from '../fill/admission.js';
import { productGraphRead } from './product-graph-read.js';
import { templatesOf } from '../graph/product-templates.js';
import { readRunAgentExchanges } from '../fill/agent-exchange.js';
import { AgentRefusals } from '../fill/agent-phase.js';
import { agentFailureFolder } from '../fill/run-records.js';
import { engineDisplay } from '../server/engine-location.js';
import { repositoryCounts, repositoryPins } from '../graph/records.js';
import { authoredImportHost } from '../adapters/authored-import.js';
import { withSpanSync } from '../obs/trace.js';
/**
 * One product's knowledge wiki (decision 0029): the product's own graph store,
 * the fill that writes it, and the reads that draw its pages.
 *
 * The store is a PostgreSQL database on a server of its own under the machine's
 * state (outside the product repository: 0023, a derived index is rebuilt, never transferred),
 * named by the product's id, which survives a rename of its folder. A fill
 * runs the extract driver over each repository the manifest declares, into
 * that store, one commit at a time; after each commit the pages that are open
 * are told to read again (`subscribe`). What each repository was filled to is
 * the graph's own repository entity and its as-is edge, so a source view shows
 * the bytes the graph's spans were read from, and a restarted server still knows.
 */
import { here } from '../model/raise.js';
import { executeManualOperation, type ManualRequest } from '../graph/manual-operation.js';
import { producerIdentityOf, type ProducerBinding } from '../graph/producer-binding.js';
import { whoIsTheUser } from '../identity/identity.js';
type ResolveDisputeInput = Extract<Parameters<typeof executeManualOperation>[2], { kind: 'resolve-dispute' }>['input'];
import { setProductOperationRunState } from '../graph/operation-host.js';
import { failRequestedFill } from './fill-run.js';
import { KindCountsCache } from './kind-counts-cache.js';
import { logsAnswer, type LogPage, type LogQuery } from './logs.js';
import { cancelRun, DEFAULT_ORCHESTRATOR_LIMITS, failAndSettleRun, finishRunPartial, RUN_ORPHAN_AFTER_MS, type RunCleanupContext } from '../fill/orchestrator.js';
import { createOneGraphSchema } from '../graph/one-graph.js';
import type { FillStateDatabase } from '../graph/fill-state.js';
import { EMPTY_CONTRACT } from '../graph/contract.js';
import { withAssertionContract, withSystemContract } from '../graph/system-contract.js';
import { declaredEdgeReads, declaredKindReads, graphContractOf } from '../fill/stages/plugin-contract.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { requestStorePreparation, requestStoreReset } from '../product/store-preparation.js';
import { applicabilitySnapshotOf, readApplicability } from '../graph/applicability.js';
import { boundedReadOwner, connectionShare, createDatabaseOwner, type DatabaseOwner } from '../adapters/database-owner.js';
import { sharedRead, type SharedRead } from './shared-read.js';
import { openPreparedDatabaseOwner } from '../adapters/store-readiness.js';
import { SCHEMA_LOCK_SQL, storeSchemaLockKey } from '../adapters/schema-lock.js';
import { byCodePoint } from '../model/order.js';
import { MANIFEST_FILE, readProductLocation, type ProductIdentity, type ProductLocation } from '../product/manifest.js';
import { MANIFESTS_GUIDE } from '../product/guides.js';
import { productRepositoryId } from '../product/identity.js';
import { resolveFileText } from './file-text-kind.js';
import { KINDS_FILE, type readKindsFrom, type KindsManifest } from '../product/manifest/kinds.js';
import { applyReset, planReset, type ResetPlan } from './reset.js';
import type { KnowledgeFillResult, KnowledgeFillRun } from './fill-run.js';
import type { EnqueueResult } from '../fill/queue.js';
import { enqueueFillRun, FILL_RUN_QUEUE, openFillRunQueue, openRunOwnership } from '../fill/run-jobs.js';
import { declareFileTextQueue, readFileTextByBlob } from './file-texts.js';
import { startKnowledgeFill } from './fill-run.js';
import { prepareFillRunListEntry, readFillRunDetail, readFillRunStepChanges, usageReportOf } from './fill-runs.js';
import { questionProjection } from './question-projection.js';
import { readWaitingQuestions } from '../graph/questions.js';
import { FINAL_RUN_STATES, isFinalRunState, isFinalUnitState, runPhaseOf, type RunState } from '../fill/fsm.js';
import { askRunControl, askRunStop, readFillEnd, readProgressNotices, readRunBounds, readRunConfiguration, readRunPauseSetting, readRunPublicationCount, recordRunPauseSetting, recordRunPauseSettingIn, type RunBounds, type RunStepChange, type StepChangeHistory, writeCancelledEndIfUnfinished, writeFillEndIfAbsent, writeFillEndIfPausedOrAbsent, writeOrchestration } from '../graph/fill-orchestration.js';
import { readProducerOutcomes } from '../graph/producer-outcomes.js';
import { createRun, createRunIn, readActiveRunId, readProductFillState, readRuns, hasSuccessfulFill, readRun, readRunIn, readRunStatus, readLiveRun, liveRunOf, readRunUnits, readRunUnitsIn, readStoreFillRun, readStoreStamp, storeFillRunOf, type RunRecord } from '../graph/fill-state.js';
import type { OuterTransaction } from '../history-types.js';
import { fillWritesPages } from '../fill/steps.js';
import { headCommitOf } from '../product/fill-updates.js';
import { pluginsFillingKind, pluginTurnUnitId } from '../fill/plugin-turns.js';
import { GraphReader, type GeneratedEdgeRead, type GeneratedKindRead } from './graph-read.js';
import { graphMarkdownEntities, pageOpinionKinds } from './markdown.js';
import type { AgentOffer, ChangeNotice, ChangedPage, FillErrorView, FillProgressView, FillRunView, FillState, RepositoryCounts, WikiStatus, WriterState, WriterBounds } from './model.js';
import { kindOfUnit } from './unit-kind.js';
import { fillProgressOfUnits } from './fill-progress.js';
import { readTraceRunSummary, TraceChangedError, TraceSpanReader, type TraceRunSummaryValue } from '../obs/trace-report.js';
import { traceContext, withSpan, withTraceContext } from '../obs/trace.js';
import { assertPluginTurnsEnabled } from '../product/manifest/fill-config.js';
import { engineFirstFillStages } from '../product/manifest/workflows.js';
import { agentNeedMessage, planManifestFill } from '../plugin/fill-declarations.js';
import { previewStagesFill, readFillPreviewInputs } from '../product/fill-stages.js';
import { describeFillPlan, fillPlanView, prepareFillAdmission, type ConfirmableFillPlan, type FillPlanView } from './fill-plan.js';
import { fillStepKey } from './fill-steps.js';
import { readFillTargets } from './fill-targets.js';
import { configuredPluginAgent, savedWritingAgent, pluginAgentOptions, fillAdapterRevision, adapterOf, readAgentSettings, installAdapter, offers, offersWithVersions, queryAgentChoices, WRITER_AGENTS, WRITER_BOUNDS } from './agents.js';
import { DEFAULT_EDITORIAL_REQUESTS_PER_PAGE, MAX_EDITORIAL_REQUESTS } from '../knowledge/editorial.js';
import { isModelRole, modelPair, resolveModelRoles, type ModelAssignments, type ModelPair, type ModelRole, type ModelRoleView } from './model-roles.js';
import type { AgentChoices, AgentPreferences } from '../fill/acp-choices.js';
import { journalFolder, journalOfUnit, NO_COUNTERS, readJournalFile, type Journal, type PageJournal } from '../knowledge/journal.js';
import { type UnitAgent } from '../knowledge/units.js';
import { CONTENT_LANGUAGES } from '../knowledge/units.js';
import type { DraftEnv } from '../product/home.js';
import { groupViews } from './catalog-view.js';
import { ACTIVE_FILL_FILE, CHANGED_PAGES_FILE, invalidateInterruptedRun, readChangedPages } from './changed-pages.js';
import { acpGraphJudge } from './graph-verdict-acp-judge.js';
import { graphVerdictFile, loadGraphSnapshot, readGraphVerdictState, writeGraphVerdictBudgets, writeGraphVerdictState } from './graph-verdict-store.js';
import { GRAPH_VERDICT_VALIDATOR_VERSION, graphVerdictFingerprint, graphVerdictReport, graphVerdictRows, graphVerdictsRunnable, runGraphVerdicts, type GraphEvidenceAddress, type GraphEvidenceContent, type GraphJudge, type GraphJudgeFactory, type GraphVerdictBudgets, type GraphVerdictMetrics, type GraphVerdictReport, type GraphVerdictRow } from './graph-verdicts.js';
import { documentOpinions } from './anchors.js';
import { Resolver } from './resolve.js';
import { graphProblemDismissals } from '../loop/graph.js';
import { commitFiles, localIdentity, LoopRefusal } from '../loop/answer.js';
import { pinnedProductSources, sourceRange, sourceTextOf, visibleSourcePath } from './product-pinned-source.js';
import type { RepositoryPin as PinnedRepositoryPin } from '../plugin/repository-snapshot.js';
import type { FileTextResult } from './file-text-shape.js';
import { planRefresh, type RefreshPlan } from '../loop/plan.js';
import { type Problem, type ProblemGroupPage, type ProblemListing, type ProblemSummary } from '../loop/views.js';
import { collectNonEvidenceProblems, collectProblems, collectProblemSummary, findEvidenceProblemById, linkProblemsSlice, linkProblemTasks, readEvidenceProblemPage } from '../problems/index.js';
import { defaultSettings, type ProblemSection } from '../problems/types.js';
import { WikiReadError } from './read-error.js';
import { sourcesListing, type SourceRepository, type SourcesListing } from './sources.js';
import { productStoreFolder, storeDatabasePath } from '../product/store.js';
import { writeProblemDismissal } from '../loop/problem-files.js';
import { problemFingerprint, problemTaskLanguage, problemTaskRecord, problemTaskRefusal, problemTaskSource } from '../loop/problem-task.js';
import type { Author } from '../loop/entities.js';
import type { ProblemLink } from '../problems/types.js';
import { entityPageAddress } from './addresses.js';
import { reportedNewTokens } from '../fill/agent-meter.js';
import { noRunUsage, readKindUsage, readRunObservedUsage, readRunObservedUsages, type KindUsageView } from '../adapters/agent-usage.js';
import type { AgentUsageReport } from '../graph/agent-usage.js';
import { installSystemSources, personBinding, personDecisionBinding, personOperationBinding, agentBinding } from '../graph/system-installation.js';
import type { InstallationOwnerName } from '../local-sign-in.js';
import { authoredEntity, fenceAuthoredCatalogue, requireAuthoredRevision, type AuthoredArguments } from '../graph/authored.js';
import { claimWork, readyWork, releaseWork, workView, type WorkListFilters } from '../graph/work-queue.js';
import type { GraphContract } from '../graph/contract.js';
import { importAuthored } from './import-authored.js';
import { authoredHistoryPresent } from '../adapters/authored-import.js';
import { publishValidatedManifests, validateProductManifests, publishCatalogueLanguage, publishedSourceText, publishedManifestInstant, readPublishedManifest, readPublishedManifestWithRevision, type PublishedManifestPoint } from '../graph/manifest-publication.js';
import { readDevelopment } from '../graph/development-read.js';
import type { DevelopmentRequest } from '../graph/door-contract.js';
import { importBeads } from '../graph/beads-import.js';
import type { BeadsLine } from '../product/beads-export.js';
import { changeWork, type WorkCommand } from '../graph/work-commands.js';
import { GraphRefusal } from '../graph/validation.js';
import { manifestPublicationState, waitForManifestPublication } from '../product/manifest-publication-state.js';
import { withManifestContract } from '../graph/manifest-contract.js';
import { getOperationAST, Kind, parse, valueFromASTUntyped, type DocumentNode, type SelectionSetNode } from 'graphql';
import { publishedManifestOf } from '../graphql/manifest.js';
import { SchemaRefusal } from '../graphql/names.js';
import { graphqlSchemaOf } from '../graphql/schema.js';
import type { MessageBody } from '../graph/graphql-execute.js';
import { readWorker, type ReadDescriptor } from '../render/read-worker.js';
import { clusterEndpoint, clusterPaths, CLUSTER_USER } from '../adapters/postgres-cluster.js';
import { CHANGE_SCOPES, listenForGraphChanges, type ChangeListener, type ChangeScope } from '../graph/change-notifications.js';
import { ReadContext, type DiagramNeighbourhood } from '../graph/graphql-read.js';
import { readPublishedTemplates } from '../graph/product-templates.js';
import { structureRevisionOf } from '../graph/graphql-execute.js';
import { WriteRefusal, writeContractOf, type WriteSource } from '../graph/graph-writes.js';
import { constitutionBindings } from '../graph/constitution-bindings.js';
import { needsInstructionRefresh } from '../graph/constitution.js';
import { refreshAgentInstructions } from '../product/agent-instructions.js';

/**
 * The run states a stop can end: a run that still holds work, in this process or another (ALX-2160). `controlFillRun`
 * validates a named stop against this list, and an unnamed stop resolves the run a restarted api did not press by it.
 */
const STOPPABLE_RUN_STATES: readonly RunState[] = ['created', 'planning', 'running', 'pausing', 'paused', 'cancelling'];

/**
 * What a manifest declares for the graph reader: the graph kinds its contract names, and the tables its own field
 * bindings build. No kind's name stands here: the manifest is the product's data and the reader reads it.
 */
function graphKindsOf(manifest: KindsManifest): { declared: ReadonlySet<string>; generated: ReadonlyMap<string, GeneratedKindRead>; edges: ReadonlyMap<string, GeneratedEdgeRead> } {
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const generated = declaredKindReads(manifest);
  const edges = declaredEdgeReads(manifest);
  for (const vertex of contract.vertex) if (!generated.has(vertex.name)) generated.set(vertex.name, {
    kind: vertex.name, table: vertex.table, key: vertex.key, keyEdges: vertex.keyEdges,
    columns: vertex.fields.filter(field => !vertex.key.includes(field.name)).map(field => field.name),
    types: Object.fromEntries(vertex.fields.map(field => [field.name, field.type])),
  });
  for (const edge of contract.edge) if (!edges.has(edge.name)) edges.set(edge.name, {
    kind: edge.name, table: edge.table, from: edge.from, to: edge.to,
    columns: edge.fields.map(field => field.name), types: Object.fromEntries(edge.fields.map(field => [field.name, field.type])),
  });
  return { declared: new Set([...contract.vertex.map(kind => kind.name), ...contract.edge.map(kind => kind.name)]), generated, edges };
}

/** One term as the glossary page states it: what it is, its other names, and the file and lines it is stated at. */
const execFileAsync = promisify(execFile);

/** The writer's id for the unit that writes one document's localized source, whose page is the document entity's own id. */
const LOCALIZED_SOURCE_UNIT = 'localized-source:';

/** The scopes of a confirmed task, each once, in the order the reader sent them. */
/**
 * The page an archify frame answers when the renderer could not draw: one sentence in the reader's language, and a
 * message to the app, which then shows the same view under a renderer that did draw.
 */
export { WikiReadError } from './read-error.js';

/** A reader nobody has asked for this long is closed, and its memory given back; the next page opens it again. */
const READER_IDLE_MS = 10 * 60_000;

/**
 * How long the store's wake waits before asking again for a store that was not ready (ALX-2181): a page that opens while
 * the catalogue is being published is told what landed as soon as the store answers, without reopening itself.
 */
const WATCH_RETRY_MS = 2_000;

/** Store stamps are assertion sequences. The empty store has no sequence yet. */
function newerStoreStamp(stamp: string, current: string | undefined): boolean {
  return stamp !== current && (current === undefined || (stamp !== '-' && (current === '-' || BigInt(stamp) > BigInt(current))));
}

/**
 * The store's connections the Problems listing may hold at once (ALX-2081). The pool holds eight; a listing that took
 * all of them made every page wait for a connection and answer TIMEOUT, so it is given two.
 */
/**
 * How many questions an agent opened and no person answered the Problems page lists: the rows it shows, never the count
 * it makes (ALX-3472). The questions beyond it are said as a note, never silently dropped.
 */
const WAITING_QUESTIONS_SHOWN = 500;

const PROBLEMS_CONNECTIONS = 2;

interface ProblemRead {
  readonly manifest: KindsManifest;
  readonly owner: DatabaseOwner;
  readonly key: string;
  readonly started: number;
}

/**
 * The answers of `branches`, waited for to the last: one failure is the answer's failure, and no branch is left running
 * past the bound of the read that started it (ALX-2100).
 */
async function allOrFirst<T extends readonly unknown[]>(branches: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(branches);
  const failed = settled.find((one): one is PromiseRejectedResult => one.status === 'rejected');
  if (failed !== undefined) throw failed.reason;
  return settled.map((one) => (one as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}

/**
 * Whether a read ended at its deadline or at its caller's abort, rather than at a failure of the store: PostgreSQL's own
 * `query_canceled` (57014) is the deadline's statement timeout or the cancellation of a read whose reader left, and the
 * read's own clock answers with the abort it made.
 */
function isReadBound(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  return (error as { code?: unknown }).code === '57014';
}

/** Starts the agent that writes the pages; the error names why it cannot. */
export type AgentFactory = (agentId: string, journal: Journal) => (UnitAgent & { close(): Promise<void> }) | { error: string };

type FillPlanOptions = Omit<FillAdmissionSettings, 'language'> & {
  readonly agent?: string | null;
  readonly model?: string;
  readonly reasoning?: string;
  readonly language?: string;
};

type StartFillOptions = FillPlanOptions & {
  readonly selected?: readonly string[];
  readonly vertex?: string;
  readonly planDigest?: string;
  readonly targetRevision?: string;
  readonly signal?: AbortSignal;
  readonly expectAgent?: string | null;
  readonly task?: string;
  readonly taskPages?: readonly string[];
  readonly pluginsOnly?: boolean;
  readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean };
};

type StartFillResult =
  | { started: true; runId: string; fill: FillState; plan?: ConfirmableFillPlan; updatedPreparation?: { plan: FillPlanView; order: readonly string[] } }
  | { started: false; message: string; fill: FillState; planChanged?: true };

export interface KnowledgeProductOptions {
  /** Principal provisioned by the host transport; never derived from a mutation or Git metadata. */
  /** Whole GraphQL/diagram request budget, including worker startup (default 30 seconds). */
  readDeadlineMs?: number;
  productFolder: string;
  /** The folder the product's store lives under: `<root>/<product id>/graph`. */
  storeRoot: string;
  /** A fill that is told to stop and the clock for it; tests inject. */
  now?: () => Date;
  /** The environment the agents' adapters are found and installed by (HOME, PATH). */
  env?: DraftEnv;
  /** Starts the chosen agent for the writer; the production one starts the agent's ACP adapter. Tests inject a scripted agent. */
  agentFactory?: AgentFactory;
  /** Where the knowledge wiki says what it could not do; the host's error log. */
  errorLog?: (line: string) => void;
  /** The least time between two snapshots of the store the fill writes, in milliseconds (default 8000). */
  snapshotMs?: number;
  /**
   * Whether a press of this product asks a fill process for the run instead of running it here (madarch-8bdc.9): the
   * server's products do (the api role never fills), a `madarch fill` or a test that drives this class alone does not.
   */
  fillQueued?: boolean;
  /** Boundary of the daemon instance and its direct fill owner. */
  daemonStartedAt?: number;
  directFillRunId?: (productFolder: string) => string | undefined;
  /** Asks an agent which models it offers; the production one starts its ACP adapter. Tests inject. */
  choicesQuery?: (agentId: string, env: DraftEnv) => Promise<{ ok: true; choices: AgentChoices } | { ok: false; message: string }>;
  /** Starts a graph verdict judge for a resolved pair; tests inject a scripted one, production starts its ACP agent. */
  graphJudgeFor?: GraphJudgeFactory;
  /** A judge the host already built (jev, madarch-mwhd.1 finding 6); it reads a batch before the role judges. */
  graphJev?: GraphJudge;
  /** The host's version name for `graphJev`, part of every cache key while it is in use. */
  graphJevVersion?: string;
}

/** What the graph verdicts page and its API ask for (madarch-mwhd.1). */
export interface GraphVerdictProductView {
  readonly file: string;
  readonly budgets: GraphVerdictBudgets;
  readonly rows: readonly GraphVerdictRow[];
  readonly report: GraphVerdictReport;
  readonly metrics: GraphVerdictMetrics;
  /** True when no snapshot had changed and the previous result was read as it stood. */
  readonly cached: boolean;
}

/** What a paused run needs to be taken up, kept beside the store with the pause (madarch-m38l.17). */
interface PausedRun {
  readonly language: string;
  readonly languageChanged: boolean;
  readonly languageFrom: string;
  readonly plan?: RefreshPlan;
  /** The pages this run published before the pause: resume never asks the agent for them again. */
  readonly completedPages: readonly string[];
  readonly task?: string;
  readonly taskPages?: readonly string[];
  readonly resumed?: boolean;
}

/** What the source view answers for one file: its text at the commit read, or why the graph holds none of that version. */
export type SourceRead = { readonly text: string; readonly commit: string | null };

/** Only a root source selection needs repository revisions, including one reached through a fragment. */
function requestsSource(document: DocumentNode, name: string | null | undefined): boolean {
  const operation = getOperationAST(document, name);
  if (operation == null) return false;
  const seen = new Set<string>();
  const pending: SelectionSetNode[] = [operation.selectionSet];
  while (pending.length > 0) {
    for (const selection of pending.pop()!.selections) {
      if (selection.kind === Kind.FIELD && selection.name.value === 'source') return true;
      if (selection.kind === Kind.INLINE_FRAGMENT) pending.push(selection.selectionSet);
      if (selection.kind !== Kind.FRAGMENT_SPREAD || seen.has(selection.name.value)) continue;
      seen.add(selection.name.value);
      const fragment = document.definitions.find(definition => definition.kind === Kind.FRAGMENT_DEFINITION && definition.name.value === selection.name.value);
      if (fragment?.kind === Kind.FRAGMENT_DEFINITION) pending.push(fragment.selectionSet);
    }
  }
  return false;
}

/** A plain service query names only a built-in scalar field, independent of the product's generated types. */
function isPlainServiceQuery(document: DocumentNode, name: string | null | undefined): boolean {
  if (document.definitions.length !== 1) return false;
  const operation = getOperationAST(document, name);
  if (operation?.operation !== 'query' || operation.variableDefinitions?.length || operation.directives?.length
    || operation.selectionSet.selections.length !== 1) return false;
  const [field] = operation.selectionSet.selections;
  return field?.kind === Kind.FIELD && !field.arguments?.length && !field.directives?.length && field.selectionSet === undefined
    && ['products', 'fillStatus', 'fillRuns', 'fillPlan'].includes(field.name.value);
}

/**
 * The one critical section of a product's settings file, keyed by the file's place on this machine (madarch-guehn).
 *
 * `writer.json` is one whole JSON object and a save replaces it whole, so every save is a read, a change and a commit
 * that must not interleave with another: two overlapping saves each wrote the record they had read before the other,
 * one field was lost, and both answers still said `ok: true` (an audit's six runs out of six, ALX-3155 finding 1).
 *
 * The section is in this process, and that is what holds today: the settings page is served by the one api process a
 * home runs (`src/product/daemon.ts` takes the home's lock), and no other entry point writes the record — `madarch
 * entity`, the graph client and the fill role read the settings and write the graph. A writer in another process would
 * need the store's own transaction boundary instead (an advisory lock around the same read, change and commit), and
 * this queue would then be the wrong owner rather than a second guard beside it: madarch keeps no second lock.
 */
const settingsWrites = new Map<string, Promise<void>>();

/** Runs one change of the settings file after the one before it, so two saves never read the record together. */
async function withSettingsWrite<T>(file: string, change: () => Promise<T>): Promise<T> {
  const previous = settingsWrites.get(file);
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const queue = (previous ?? Promise.resolve()).then(() => mine);
  settingsWrites.set(file, queue);
  try {
    // The turn is the writer before this one; `queue` is what the next writer waits on, and it settles with this write.
    if (previous !== undefined) await previous;
    return await change();
  } finally {
    release();
    if (settingsWrites.get(file) === queue) settingsWrites.delete(file);
  }
}

const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;

export class KnowledgeProduct {
  private static readonly traceReader = new TraceSpanReader();
  /** The store the reads are made on: a snapshot of the primary store, or an empty one before any fill (see `fill-protocol.ts`). */
  /**
   * The store's owner, read directly (madarch-8bdc.9): one owner of `<store>/graph` in this process, no reader copy and no
   * numbered snapshot. A page's consistency is its own read's transaction, and a publication moves the generation the
   * store's numbers are cached under — `seq`, which no file names.
   */
  private reader: { owner: DatabaseOwner; seq: number } | undefined;
  /** The generation of the store this process has read: raised once per publication a fill announces. */
  private generation = 0;
  /** The store's own stamp when this process last read it: a publication moves it, whoever ran the fill. */
  private storeStamp: string | undefined;
  private announcedStoreStamp: string | undefined;
  private openedStoreStamp: string | undefined;
  private fillRunListMemo: {
    owner: DatabaseOwner;
    product: string;
    stamp: string;
    pending: Promise<{ stamp: string; entries: Awaited<ReturnType<typeof prepareFillRunListEntry>>[] }>;
  } | undefined;
  private fillRunDetailMemo: Map<string, {
    owner: DatabaseOwner;
    product: string;
    stamp: string;
    pending: Promise<{
      stamp: string;
      run: RunRecord;
      storeRun: RunRecord | null;
      usage: AgentUsageReport;
      configuration: Awaited<ReturnType<typeof readRunConfiguration>>;
      base: Awaited<ReturnType<KnowledgeProduct['readFillRunDetailRecord']>>;
      sealedView?: Awaited<ReturnType<KnowledgeProduct['readFillRunDetailRecord']>> & ReturnType<KnowledgeProduct['readRunTraceFiles']> & { readonly traceSealed: true };
    } | null>;
  }> | undefined;
  private fillRunStepHistoryMemo: Map<string, {
    owner: DatabaseOwner;
    product: string;
    stamp: string;
    changes: readonly RunStepChange[];
  }> | undefined;
  private fillPlanForecastMemo: Map<string, {
    owner: DatabaseOwner;
    stamp: string;
    pinsKey: string;
    pending: Promise<Awaited<ReturnType<KnowledgeProduct['prepareFillPlan']>>>;
  }> | undefined;
  private fillStateMemo: {
    owner: DatabaseOwner;
    snapshot: Awaited<ReturnType<typeof readProductFillState>>;
    configuration: Awaited<ReturnType<typeof readRunConfiguration>>;
    usage: AgentUsageReport | null | undefined;
    outcomes: Map<string, Awaited<ReturnType<typeof readProducerOutcomes>>>;
    outcomesComplete: boolean;
    ends: Map<string, Awaited<ReturnType<typeof readFillEnd>>>;
    /** The bounds the runs the answer names were pressed with and what their planning made of them (madarch-huq3.2). */
    bounds: Map<string, RunBounds>;
    /** The live run's progress, read in the same snapshot: the status poll reads no byte of the run's raw trace. */
    progress?: { readonly runId: string; readonly view: FillProgressView };
  } | undefined;

  private fillStateFlight: {
    owner: DatabaseOwner;
    product: string;
    stamp: string;
    pending: Promise<NonNullable<KnowledgeProduct['fillStateMemo']>>;
  } | undefined;

  /** All fill reads share the stamp of the transaction that read them. */
  private async productFillState(owner: DatabaseOwner, product: string) {
    const cached = this.fillStateMemo;
    // The first read has no cached snapshot to validate. Its transaction reads the definitive stamp.
    const openingStamp = cached === undefined && this.fillStateFlight === undefined && this.reader?.owner === owner
      ? this.storeStamp : undefined;
    const stamp = openingStamp ?? await readStoreStamp(owner);
    if (cached?.owner === owner && cached.snapshot.stamp === stamp && cached.usage !== undefined && cached.outcomesComplete) return cached;
    const flight = this.fillStateFlight;
    if (flight?.owner === owner && flight.product === product && flight.stamp === stamp) return await flight.pending;
    const pending = this.readProductFillMemo(owner, product);
    const next = {owner, product, stamp, pending};
    this.fillStateFlight = next;
    try {
      return await pending;
    } finally {
      if (this.fillStateFlight === next) this.fillStateFlight = undefined;
    }
  }

  private async readProductFillMemo(owner: DatabaseOwner, product: string): Promise<NonNullable<KnowledgeProduct['fillStateMemo']>> {
    const memo = await owner.transaction('snapshot', async tx => {
      const database: Pick<DatabaseOwner, 'location' | 'transaction'> = {
        location: owner.location, transaction: async (_kind, work) => await work(tx),
      };
      const snapshot = await readProductFillState(database, product);
      const latest = snapshot.runs[0];
      // The live run's units are the poll's progress (ALX-2182): read with the run record, so an unchanged poll reads
      // nothing at all and a poll costs one bounded read of the units the run holds, never its raw trace. The run is the
      // snapshot's own (ALX-2211): a second walk of the history charged every revision shift for the runs this read
      // already holds, and its price grew with the product's history beside one live run.
      const live = liveRunOf(snapshot);
      const progress = live === null ? undefined : await readRunUnitsIn(tx, live.runId)
        .then(units => ({ runId: live.runId, view: fillProgressOfUnits(units) }))
        .catch(() => undefined);
      const configuration = latest === undefined ? null : await readRunConfiguration(database, latest.runId, true).catch(() => null);
      const ends = new Map<string, Awaited<ReturnType<typeof readFillEnd>>>();
      for (const run of snapshot.runs.filter(run => FINAL_RUN_STATES.includes(run.state) && (run.runId === latest?.runId || run.runId === this.fillRunId || run.runId === snapshot.chain?.context.activeRunId))) {
        ends.set(run.runId, await readFillEnd(database, run.runId).catch(() => null));
      }
      // The bounds of the runs this answer may name: a product whose press limited the units it plans says so in `/api/status`
      // (madarch-huq3.2), read with the run records the same snapshot holds.
      const bounds = new Map<string, RunBounds>();
      for (const runId of new Set([latest?.runId, this.fillRunId, snapshot.chain?.context.activeRunId])) {
        if (runId === undefined || runId === null) continue;
        bounds.set(runId, await readRunBounds(database, runId).catch(() => ({ maxUnits: null, retries: null, plannedUnits: 0, leftOutUnits: 0 })));
      }
      const { outcomes, outcomesComplete } = await withSpan('fill.producer-outcomes.snapshot', {}, async () => {
        const outcomes = new Map<string, Awaited<ReturnType<typeof readProducerOutcomes>>>();
        let outcomesComplete = true;
        const runIds = new Set([latest?.runId, this.fillRunId, snapshot.chain?.context.activeRunId]);
        for (const runId of runIds) {
          if (runId === undefined || runId === null) continue;
          // Optional metrics must not abort the core snapshot, even on an SQL error.
          await tx.query('SAVEPOINT producer_outcomes');
          try {
            outcomes.set(runId, await readProducerOutcomes(database, { runId }));
          } catch {
            await tx.query('ROLLBACK TO SAVEPOINT producer_outcomes');
            outcomesComplete = false;
          } finally {
            await tx.query('RELEASE SAVEPOINT producer_outcomes');
          }
        }
        return { outcomes, outcomesComplete };
      });
      let usage: AgentUsageReport | null | undefined = null;
      if (latest !== undefined) {
        await tx.query('SAVEPOINT agent_usage');
        try {
          usage = usageReportOf(await readRunObservedUsage(database, latest.runId));
        } catch {
          // Keep the run state and let the next poll retry the optional usage read.
          await tx.query('ROLLBACK TO SAVEPOINT agent_usage');
          usage = undefined;
        } finally {
          await tx.query('RELEASE SAVEPOINT agent_usage');
        }
      }
      return { owner, snapshot, configuration, usage, outcomes, outcomesComplete, ends, bounds, ...(progress === undefined ? {} : { progress }) };
    });
    const previous = this.fillStateMemo;
    if (previous?.owner === owner) {
      const before = previous.snapshot.stamp;
      const after = memo.snapshot.stamp;
      if (before === after && previous.usage !== undefined && previous.outcomesComplete) return previous;
      if (newerStoreStamp(before, after)) return previous;
    }
    this.fillStateMemo = memo;
    return memo;
  }

  private opening: Promise<void> | undefined;
  private readonly initialPins = new WeakMap<DatabaseOwner, Promise<void>>();
  private pinSnapshot: (NonNullable<Parameters<typeof repositoryCounts>[3]> & { readonly owner: DatabaseOwner }) | undefined;
  private storeOpening: Promise<DatabaseOwner | null> | undefined;
  /** The store's fill-run queue, opened with the store and closed with it (madarch-8bdc.9). */
  private fillQueue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
  private fill: FillState = { state: 'idle' };
  private running: Promise<void> | undefined;
  /** Closing cancels only the wait, not the daemon-owned publication. */
  private readonly publicationWait = new AbortController();
  /** The fill the store is running now, as its host controls it; undefined between runs. */
  private fillRun: KnowledgeFillRun | undefined;
  /** The run id of the fill under way: the trace it writes is read by that id, never as "the newest file". */
  private fillRunId: string | undefined;
  /** A person asked for a stop: the run ends now, and the page in progress stays as it was before the run. */
  private stopAsked = false;
  /** The pause kept beside the store was read into this product's state; one read is enough for the life of the process. */
  private pauseRestored = false;
  /** The paused run a next fill takes up, if this product has one. */
  private pausedRun: PausedRun | undefined;
  private closed = false;
  private readonly listeners = new Set<(notice: ChangeNotice) => void>();
  /** The last run's progress already announced and the state it was last announced at. */
  private progressNotice: { runId: string; seq: number; afterStamp?: string } | undefined;
  private lastRunState: { runId: string; state: string } | undefined;
  private readonly pins = new Map<string, RepositoryPin>();
  private revision = 0;
  /** The revision each scope stands at (ALX-2181): what a stream's opening notice answers a reader that reconnected. */
  private readonly scopeRevisions: Record<ChangeScope, string> = { catalogue: '', fact: '', run: '' };
  /** The store's wake for the pages that are open (ALX-2181): one listener per product, closed with it. */
  private changeListener: ChangeListener | undefined;
  private changeWatch: Promise<void> | undefined;
  /** A wake that arrived while one was applied: at most one repeat waits behind it, with the kinds it stated. */
  private changeDirty: { readonly scopes: readonly ChangeScope[]; readonly kinds?: readonly string[] } | undefined;
  private changeApplying = false;
  /** The store's wake is asked for again after a store that was not ready (ALX-2181): a page stays open meanwhile. */
  private changeRetry: ReturnType<typeof setTimeout> | undefined;
  private changeWatchNeedsRefresh = false;
  private writer: WriterState = { state: 'idle', agent: null, units: [] };
  private writerAgent: { close(): Promise<void> } | undefined;
  private installing: Promise<unknown> | undefined;
  private choosing: Promise<unknown> = Promise.resolve();
  private choiceWrites = 0;
  private swapping: Promise<void> = Promise.resolve();
  /** A reset is under way: no fill starts meanwhile, and no second reset. */
  private resetting = false;
  private verdictRun: Promise<GraphVerdictProductView> | undefined;
  private lastUse = Date.now();
  /**
   * The Problems listing, kept until the inputs the Problems page reads change (madarch-m38l.19). A status poll reads
   * it; a page's badge reads it; the Problems page, the first reader of a product and a background refresh collect it.
   */
  private readonly problemsCache = new Map<'count' | 'listing', { key: string; sequence: number; listing: ProblemListing }>();
  private problemsSummaryCache: { key: string; sequence: number; summary: ProblemSummary; otherProblems: readonly Problem[]; dismissed: ReadonlySet<string> } | undefined;
  private readonly problemsGroupPageCache = new Map<string, { key: string; page: ProblemGroupPage }>();
  /**
   * The listing being collected for a key: a reader that asks while it runs waits for the same work, never a second walk.
   * Its readers are counted, so one of them leaving cancels that reader's wait and not the listing of the others (ALX-2100).
   */
  private readonly problemsFlight = new Map<'count' | 'listing', { key: string; read: SharedRead<ProblemListing> }>();
  private problemsSummaryFlight: { key: string; read: SharedRead<{ summary: ProblemSummary; otherProblems: readonly Problem[]; dismissed: ReadonlySet<string> }> } | undefined;
  private readonly problemsGroupPageFlight = new Map<string, SharedRead<ProblemGroupPage>>();
  /** Every listing that has not answered yet, a superseded key's included: a reset or a close waits for all of them. */
  private readonly problemsReads = new Set<SharedRead<unknown>>();
  /** The product's own two connections, shared by every listing: a changed key adds a walk, never two more connections. */
  private readonly problemsConnections = connectionShare(PROBLEMS_CONNECTIONS);
  /** Orders collections, so a listing for older inputs that lands late never replaces a newer one. */
  private problemsSequence = 0;
  private idleTimer: ReturnType<typeof setInterval> | undefined;
  /** The pages the last fill changed, as told and as kept beside the store (madarch-u3vw2). */
  private changedPages: ChangedPage[] | undefined;
  private changedLoaded = false;
  /** When this product reader instance started: only runs older than this predate this server launch (ALX-3949). */
  private readonly startedAt: number;
  /** Whether this server instance confirmed no unrecovered pre-startup live run remains (ALX-3949). */
  private startupRecovered = false;
  private readonly recoveryCancellations = new Set<string>();
  /** In-flight startup recovery check, shared by concurrent callers while `startupRecovered` is false. */
  private startupRecovery: Promise<void> | undefined;

  constructor(private readonly options: KnowledgeProductOptions) {
    this.startedAt = options.daemonStartedAt ?? PROCESS_STARTED_AT;
    this.invalidateInterruptedRun();
  }

  get readDeadlineMs(): number {
    const bound = this.options.readDeadlineMs ?? Number(this.env.MADARCH_READ_DEADLINE_MS ?? 30_000);
    if (!Number.isFinite(bound) || bound <= 0) throw new Error(`${import.meta.path}:1: readDeadlineMs / MADARCH_READ_DEADLINE_MS must be a positive number of milliseconds`);
    return bound;
  }

  /**
   * The API holds the server lease; isolated readers borrow only a client connection. The store folder and the knowledge
   * root travel with it: the read worker answers the logs page from the machine's own files, and a descriptor without
   * them answers `Query.logs` with null, which the non-nullable field refuses (madarch-64o5.200).
   */
  async readDescriptor(withSources?: boolean): Promise<ReadDescriptor> {
    // A GraphQL page reads its own snapshot. A source request needs the linked repositories' pins and fill state.
    const graphOnly = withSources === false;
    const owner = await this.open(graphOnly);
    if (!graphOnly) await this.followStoreFill();
    const store = this.storeFolder();
    const endpoint = clusterEndpoint(clusterPaths(storeDatabasePath(store)).socketDir);
    const product = withSources ? (await readPublishedManifest(owner))?.productIdentity : undefined;
    const sourceRevisions = product === undefined ? undefined : { seq: this.reader!.seq, commits: await this.sourceRevisions(product) };
    return { folder: this.folder, connection: { ...endpoint, user: CLUSTER_USER, database: 'madarch' }, store, knowledgeRoot: this.options.storeRoot, ...(sourceRevisions === undefined ? {} : { sourceRevisions }) };
  }

  get folder(): string {
    return this.options.productFolder;
  }


  private singleRepository(manifest: KindsManifest): { name: string; path: string; commit: string } | undefined {
    const repositories = this.repositories(manifest.productIdentity).filter((repo) => repo.present);
    if (repositories.length !== 1) return undefined;
    const pin = this.pins.get(repositories[0]!.name);
    return pin === undefined || pin.head === '' ? undefined : { name: repositories[0]!.name, path: repositories[0]!.path, commit: pin.head };
  }


  /** A person's explicit entity action never fills the product or installs a manifest. */
  async authored(action: 'create' | 'update' | 'delete' | 'list', kind: string, args: AuthoredArguments, ownerName?: InstallationOwnerName, delegation?: { attribution: DelegatedAttribution; kinds: readonly string[] | null }) {
    return await withSpan('authored.action', { 'authored.action': action, 'authored.kind': kind }, async () => {
      const owner: DatabaseOwner = await this.open();
      const published = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx, {}, this.publishedManifests));
      const identity = this.product();
      if ('message' in identity) throw new LoopRefusal(409, identity.message);
      if (published === undefined) throw new LoopRefusal(409, `${join(this.folder, KINDS_FILE)}:1: the graph holds no published catalogue`);
      const { manifest, revision } = published;
      if (args.catalogueRevision !== undefined) requireAuthoredRevision(args.catalogueRevision, revision);
      if (manifest.findings.length > 0) {
        const first = manifest.findings[0]!;
        throw new LoopRefusal(409, `${resolve(this.folder, first.file)}:${first.line}: ${first.message}`);
      }
      const writing = action === 'create' || action === 'update' || action === 'delete';
      if (writing && ownerName === undefined) throw new Error('Authored writes require the authenticated owner name.');
      const binding = ownerName === undefined ? undefined : await personBinding(owner, graphContractOf(manifest), ownerName, delegation?.kinds);
      const answer = await owner.transaction(writing ? 'write' : 'snapshot', async (tx) => {
        if (writing) await fenceAuthoredCatalogue(tx, revision, this.publishedManifests);
        const result = await authoredEntity(tx, manifest, identity.name, binding, action === 'update' ? 'edit' : action, kind, args, undefined, delegation?.attribution);
        if (writing) {
          await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        }
        return result;
      });
      if (writing) {
        if (constitutionBindings(manifest)?.kinds.has(kind)) await this.refreshInstructions(owner, kind);
        this.generation += 1;
        if (this.reader !== undefined) this.reader.seq = this.generation;
        this.manifestMemo = undefined;
        this.kindCountsCache.clear();
      }
      if (binding === undefined || ownerName === undefined) return answer;
      return { ...answer, author: { id: producerIdentityOf(binding).principalUid, label: ownerName.label },
        ...(delegation === undefined ? {} : { delegation: delegation.attribution }) };
    });
  }

  /** Update the retained person in a published graph without opening the fill or changing its catalogue. */
  async projectOwnerName(ownerName: InstallationOwnerName): Promise<void> {
    const owner = await this.openStore(true);
    if (owner === null) return;
    const manifest = await readPublishedManifest(owner);
    if (manifest !== undefined) await installSystemSources(owner, withSystemContract(graphContractOf(manifest)), ownerName);
  }

  /** The server's work queue over this product's published catalogue and shared store. */
  async workQueue() {
    const owner: DatabaseOwner = await this.open();
    const manifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
    if (manifest === undefined) throw new WriteRefusal('the graph holds no published manifest');
    return {
      bindLocalPerson: async () => {
        const identity = await localIdentity(this.folder, { ...process.env, ...this.options.env });
        return personBinding(owner, graphContractOf(manifest), identity.name);
      },
      ready: (policy?: Parameters<typeof readyWork>[2]) => readyWork(owner, manifest, policy),
      claim: (actor: ProducerBinding, uid: string, options?: Parameters<typeof claimWork>[4]) =>
        claimWork(owner, manifest, actor, uid, options),
      release: (actor: ProducerBinding, reservationId: string) => releaseWork(owner, manifest, actor, reservationId),
    };
  }

  async workView(reference?: string, options: WorkListFilters & { publishedOnly?: boolean } = {}) {
    const owner = options.publishedOnly ? await this.openStore(true) : await this.open(true);
    if (owner === null) throw new WriteRefusal('the store has no published work catalogue; run madarch start first');
    const identity = this.product();
    if ('message' in identity) throw new LoopRefusal(409, identity.message);
    return owner.transaction('snapshot', async tx => {
      const manifest = await readPublishedManifest(tx);
      if (manifest === undefined) throw new WriteRefusal('the graph holds no published manifest');
      return workView(tx, manifest, identity.name, reference, options.details, options);
    });
  }

  async listWork(filters: WorkListFilters) {
    return (await this.workView(undefined, { ...filters, publishedOnly: true })).items!;
  }

  async importBeads(file: string, lines: readonly BeadsLine[]) {
    const { owner, manifest } = await this.publishedWork();
    const result = await importBeads(owner, manifest, () => this.workBinding(owner, manifest), file, lines);
    this.kindCountsCache.clear();
    return result;
  }

  async changeWork(command: WorkCommand) {
    const { owner, identity, manifest, binding } = await this.workAuthor();
    const answer = await changeWork(owner, manifest, identity.name, binding, command);
    this.kindCountsCache.clear();
    return answer;
  }

  private async publishedWork() {
    const identity = this.product();
    if ('message' in identity) throw new LoopRefusal(409, identity.message);
    this.requireManifestPublication();
    const prepared = await this.openStore(true);
    const published = await prepared?.transaction('snapshot', tx => readPublishedManifest(tx));
    if (prepared !== null && published !== undefined) return { owner: prepared, identity, manifest: published };
    const owner = await this.open(true);
    const manifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
    if (manifest === undefined) throw new WriteRefusal('the graph holds no published manifest');
    return { owner, identity, manifest };
  }

  private async workBinding(owner: DatabaseOwner, manifest: KindsManifest) {
    const person = await localIdentity(this.folder, { ...process.env, ...this.options.env });
    return personBinding(owner, graphContractOf(manifest), person.name);
  }

  private async workAuthor() {
    const work = await this.publishedWork();
    return { ...work, binding: await this.workBinding(work.owner, work.manifest) };
  }

  /** Explicitly migrate the retired sources; a fill and a normal CRUD call never import them. */
  async importAuthored(ownerName: InstallationOwnerName) {
    return await withSpan('authored.import', {}, async () => {
      const owner: DatabaseOwner = await this.open();
      await this.followStoreFill();
      const read = await this.manifestRead(this.folder);
      const identity = this.product();
      if ('message' in identity) throw new LoopRefusal(409, identity.message);
      if (!read.present || (this.pins.size === 0 && !await hasSuccessfulFill(owner, identity.name))) throw new LoopRefusal(409, `${join(this.folder, KINDS_FILE)}:1: open the catalogue and press Fill first.`);
      const binding = await personOperationBinding(owner, withAssertionContract(writeContractOf(read.manifest)), 'authored-import', ownerName);
      const result = await importAuthored(this.folder, authoredImportHost(owner, binding), read.manifest, identity.name, `person:${producerIdentityOf(binding).principalUid}`);
      if (constitutionBindings(read.manifest) !== undefined) await this.refreshInstructions(owner);
      this.generation += 1;
      if (this.reader !== undefined) this.reader.seq = this.generation;
      this.manifestMemo = undefined;
      this.notify();
      return result;
    });
  }

  /** The product as its manifest reads; refused when it cannot be. */
  product(): ProductLocation | { message: string } {
    const read = readProductLocation(this.options.productFolder);
    if (!read.ok) return { message: `${read.file}:${read.line}: ${read.message}` };
    return read.product;
  }

  private storeFolder(): string {
    return productStoreFolder(this.options.productFolder, this.options.storeRoot);
  }


  /** Connects to the prepared store without reading or publishing the catalogue. */
  private async openStore(): Promise<DatabaseOwner>;
  private async openStore(preparedOnly: true): Promise<DatabaseOwner | null>;
  private async openStore(preparedOnly = false): Promise<DatabaseOwner | null> {
    if (this.closed) throw new Error('the wiki is shutting down');
    this.lastUse = Date.now();
    this.idleTimer ??= setInterval(() => { void this.closeIfIdle(); }, 60_000).unref();
    this.storeOpening ??= preparedOnly
      ? openPreparedDatabaseOwner(storeDatabasePath(this.storeFolder()), ['one-graph'])
      : createDatabaseOwner({ store: storeDatabasePath(this.storeFolder()), connectOnly: true });
    const opening = this.storeOpening;
    try {
      const owner = await opening;
      if (owner === null) {
        if (this.storeOpening === opening) this.storeOpening = undefined;
        if (!preparedOnly) return await this.openStore();
      }
      return owner;
    } catch (error) {
      if (this.storeOpening === opening) this.storeOpening = undefined;
      throw error;
    }
  }

  /**
   * Opens the store once, in this process (madarch-8bdc.9): the wiki reads the database the fill writes, directly. A store
   * with no tables at all (an empty folder the home made, or an earlier madarch's) is given them here, as the fill's own
   * schema does, so a first read is an empty page and never a missing relation; a store that has them is read and not
   * touched — a write here would lock the tables a running fill publishes into.
   */
  private async fillDatabase(owner:DatabaseOwner):Promise<FillStateDatabase>{
    const manifest=await owner.run(tx=>readPublishedManifest(tx));
    const graphContract=withAssertionContract(withManifestContract(manifest === undefined ? EMPTY_CONTRACT : graphContractOf(manifest)));
    return {transaction:owner.transaction.bind(owner),graphContract};
  }

  private requireManifestPublication(publishedForPreparation = false) {
    const publication = manifestPublicationState(this.folder);
    if (publication?.status === 'pending' && !publishedForPreparation) throw new WikiReadError('The catalogue is being published. Please wait.');
    if (publication?.status === 'failed') throw new WikiReadError(`The catalogue could not be published: ${publication.message}`);
    return publication;
  }

  private async open(graphOnly = false, publishedForPreparation = false): Promise<DatabaseOwner> {
    if (this.closed) throw new Error('the wiki is shutting down');
    const publication = this.requireManifestPublication(publishedForPreparation);
    this.lastUse = Date.now();
    this.opening ??= (async () => {
      let owner: DatabaseOwner | null = null;
      try {
        // A standalone reader may publish the first catalogue to its own store. An existing publication
        // remains the authority when this reader reopens, including after a working-tree edit.
        if (publication === undefined) owner = await this.openStore(true);
        const manifests = publication === undefined && (owner === null || await readPublishedManifest(owner) === undefined)
          ? validateProductManifests(this.folder)
          : undefined;
        let publicationContract = EMPTY_CONTRACT;
        if (manifests !== undefined) {
          if (!manifests.ok) throw new Error(manifests.findings.map(finding => finding.file + ':' + finding.line + ': ' + finding.message).join('\n'));
          publicationContract = manifests.value === undefined ? EMPTY_CONTRACT : graphContractOf(manifests.value.manifest);
          await requestStorePreparation(storeDatabasePath(this.storeFolder()), withManifestContract(publicationContract));
        }
        owner ??= await this.openStore();
        await owner.ready;
        if (manifests?.ok && manifests.value !== undefined) await publishValidatedManifests(owner, manifests.value, withManifestContract(publicationContract));
        await this.ensureStoreTables(owner);
        if (this.options.fillQueued === true && !this.startupRecovered) {
          await this.ensureStartupRecovery(owner);
        }
        this.storeStamp = await readStoreStamp(owner).catch(() => undefined);
        this.openedStoreStamp = this.storeStamp;
        // The opening stream names the store revision even when this reader has emitted no changes.
        const stamp = this.storeStamp;
        if (stamp !== undefined && CHANGE_SCOPES.every(scope => this.scopeRevisions[scope] === '')) {
          this.announcedStoreStamp = stamp;
          for (const scope of CHANGE_SCOPES) this.scopeRevisions[scope] = stamp;
        }
      } catch (error) {
        // An owner that failed to open is given back: a retry must not leave a connection behind per request.
        await owner?.close().catch(() => undefined);
        this.storeOpening = undefined;
        throw error;
      }
      this.reader = { owner, seq: this.generation };
    })();
    try {
      await this.opening;
    } catch (error) {
      this.opening = undefined;
      throw error;
    }
    const owner = this.reader!.owner;
    if (this.options.fillQueued === true && !this.startupRecovered) {
      await this.ensureStartupRecovery(owner);
    }
    if (!graphOnly) {
      let loaded = this.initialPins.get(owner);
      if (loaded === undefined) {
        loaded = this.loadPins(owner).catch(error => {
          this.initialPins.delete(owner);
          throw error;
        });
        this.initialPins.set(owner, loaded);
      }
      await loaded;
    }
    return owner;
  }

  /**
   * Gives a store that has no tables the graph's and the record tables, once. A fill creating the same tables at the same
   * instant holds the locks in its own order and one of the two is chosen as the deadlock victim: that answer is
   * PostgreSQL telling this side to try again, and the second attempt finds the tables the other committed.
   */
  private async ensureStoreTables(owner: DatabaseOwner): Promise<void> {
    const there = async (): Promise<boolean> => (await owner.run(async (tx) => await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const sql = "SELECT to_regclass('public.node') IS NOT NULL AS there";
      span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
      const result = await tx.query<{ there: boolean }>(sql);
      span.setAttribute('db.rows', result.rows.length);
      return result;
    }))).rows[0]?.there === true;
    if (await there()) return;
    for (let attempt = 1; ; attempt += 1) {
      try {
        // This store's record tables too (madarch-8bdc.2.5): a store the fill has not run on is read for its repository
        // and its files, and a missing relation would be a failed page, not an empty one. The contract is the empty one:
        // this read holds no manifest yet (the graph it would be read from is what this call creates), and the fill that
        // reads the product repository adds the kinds' tables from the manifest it read.
        await createOneGraphSchema(owner, withManifestContract(EMPTY_CONTRACT));
        // Serialized with every other schema of this store (`src/adapters/schema-stamp.ts`).
        await owner.transaction('write', async (tx) => {
          await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
            const sql = SCHEMA_LOCK_SQL;
            span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
            const result = await tx.query(sql, [storeSchemaLockKey()]);
            span.setAttribute('db.rows', result.rows.length);
            return result;
          });
        });
        return;
      } catch (error) {
        const retryable = /deadlock detected/i.test(String(error)) || /could not serialize access/i.test(String(error));
        if (!retryable || attempt >= 5) throw error;
        await Bun.sleep(100 * attempt);
        if (await there()) return;
      }
    }
  }

  private pinnedSourcesMemo: { seq: number; sources: ReturnType<typeof pinnedProductSources> } | undefined;

  private async sourceRevisions(product: ProductIdentity): Promise<Map<string, string>> {
    const owner = await this.open();
    const revisions = new Map([...this.pins].filter(([, pin]) => pin.commit !== '').map(([name, pin]) => [name, pin.commit]));
    // A run state this store cannot read is answered as the last known one, never as a failed read (madarch-8bdc.9): a
    // source read falls back to the pins this process holds, as the running fill's own answer does in `followStoreFill`.
    let memo = this.fillStateMemo?.owner === owner ? this.fillStateMemo : undefined;
    try {
      memo = await this.productFillState(owner, product.name);
    } catch {
      // The store cannot be read: the answer is what this process last knew.
    }
    if (memo === undefined) return revisions;
    const { snapshot, configuration } = memo;
    // A mere press or a failed/cancelled run does not replace the last published product revision.
    const published = snapshot.runs.find(run => run.state === 'succeeded' || run.state === 'completed_partial');
    const run = published === undefined ? null : published.runId === configuration?.runId ? configuration : await readRunConfiguration(owner, published.runId);
    if (run !== null && run.snapshot.commit !== '') revisions.set(productRepositoryId(product), run.snapshot.commit);
    return revisions;
  }

  private async pinnedSources(product: ProductIdentity): Promise<ReturnType<typeof pinnedProductSources>> {
    const seq = this.reader?.seq ?? 0;
    if (this.pinnedSourcesMemo?.seq === seq) return this.pinnedSourcesMemo.sources;
    const revisions = await this.sourceRevisions(product);
    const held = this.pinnedSourcesMemo;
    if (held !== undefined && held.seq === seq) return held.sources;
    const sources = pinnedProductSources(product, revisions);
    this.pinnedSourcesMemo = { seq, sources };
    return sources;
  }

  /** One blob of a pinned repository, read through the store's one queue by the git plugin (decision 0037). */
  private async readPinnedBlob(pin: Pick<PinnedRepositoryPin, 'id' | 'root'>, blob: string, options: { readonly from?: number; readonly fromColumn?: number; readonly to?: number }): Promise<FileTextResult> {
    return await readFileTextByBlob(await this.fileTextQueue(), {
      product: this.folder, repository: pin.id, root: pin.root, blob,
      from: options.from ?? 1, fromColumn: options.fromColumn ?? null, to: options.to ?? null,
    });
  }

  /** The manifest one graph revision was read as: the whole parse stands for the revision, not for a page. */
  private manifestMemo: { seq: number; folder: string; read: ReturnType<typeof readKindsFrom> } | undefined;
  private readonly publishedManifests = new Map<string, KindsManifest>();
  /** The kind counts one graph revision answered: a poll reads them again only after a publication moves the revision. */
  private readonly kindCountsCache = new KindCountsCache();

  /** The product's kinds manifest and the declaration files beside it, read from the graph: absent when the graph holds none. */
  private async manifestRead(folder: string, graphOnly = false): Promise<ReturnType<typeof readKindsFrom>> {
    const seq = this.reader?.seq ?? 0;
    const held = this.manifestMemo;
    if (held !== undefined && held.seq === seq && held.folder === folder) return held.read;
    const manifest = !existsSync(storeDatabasePath(this.storeFolder()))
      ? undefined
      : (await (await this.open(graphOnly)).transaction('snapshot', tx => readPublishedManifestWithRevision(tx, {}, this.publishedManifests)))?.manifest;
    const read: ReturnType<typeof readKindsFrom> = manifest === undefined
      ? { present: false, file: join(folder, KINDS_FILE) }
      : { present: true, manifest };
    this.manifestMemo = { seq, folder, read };
    return read;
  }

  async publishedAccessKinds(): Promise<string[]> {
    const read = await this.manifestRead(this.folder, true);
    return read.present ? [...new Set([...read.manifest.kinds.keys(), ...(read.manifest.edges?.keys() ?? [])])].sort(byCodePoint) : [];
  }

  /** Validate selectors against the published graph, not unpublished catalogue edits. */
  async publishedKindDeclared(kind: string, includeEdges = false): Promise<boolean> {
    const read = await this.manifestRead(this.folder, true);
    return !read.present || read.manifest.kinds.has(kind) || (includeEdges && (read.manifest.edges?.has(kind) ?? false));
  }

  /**
   * The roles this product's manifest declares, in its order (decision 0031, "the roles are the product's"): the
   * reader's settings accept these and "everything" alone, and the engine keeps no role of its own.
   */
  /**
   * The product's GraphQL schema (decision 0036, sections 1 to 4), derived from its published manifest: the contract
   * the wiki and outside systems read through. A manifest whose names cannot make a schema is refused with the
   * line that declares it, never served as a smaller schema.
   */
  async graphqlSchema(): Promise<string> {
    // What the graph holds, never the checkout: an edit start has not published is no schema this product serves, and
    // the SDL answers the very schema POST /graphql reads.
    const owner: DatabaseOwner = await this.open(true);
    const manifest = await owner.transaction('snapshot', async (tx) => await readPublishedManifest(tx));
    const file = join(this.options.productFolder, KINDS_FILE);
    if (manifest === undefined) throw new WikiReadError(`${file}:1: the graph holds no published manifest: open the product once so its catalogue is published`);
    try {
      return graphqlSchemaOf(publishedManifestOf(manifest));
    } catch (error) {
      if (error instanceof SchemaRefusal) throw new WikiReadError(`${file}:1: the manifest's names cannot make a schema: ${error.message}`);
      throw error;
    }
  }

  /**
   * Runs one GraphQL operation against this product's graph (decision 0036, section 2): the manifest the start
   * published, the one executor the wiki and graph clients share, and the schema its published manifest derives.
   */
  async graphql(operation: { readonly query: string; readonly variables?: Readonly<Record<string, unknown>>; readonly operationName?: string | null; readonly lang?: string }, service: { readonly products?: () => unknown } = {}): Promise<{ readonly status: number; readonly body: MessageBody }> {
    try {
      let document: DocumentNode | undefined;
      try { document = parse(operation.query); } catch { /* the executor returns the schema refusal */ }
      if (document !== undefined && isPlainServiceQuery(document, operation.operationName) && (await this.manifestRead(this.folder, true)).present) {
        return await this.fillServiceFields(operation, document, { status: 200, body: { data: Object.create(null) } }, service);
      }
      const withSources = document !== undefined && requestsSource(document, operation.operationName);
      const answer = await readWorker(this.readDescriptor(withSources).then((descriptor): { kind: 'graphql'; descriptor: ReadDescriptor; operation: typeof operation } => ({ kind: 'graphql', descriptor, operation })), this.readDeadlineMs);
      return await this.fillServiceFields(operation, document, answer, service);
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return { status: 200, body: { errors: [{ message: 'The graph read timed out.', extensions: { code: 'TIMEOUT' } }] } };
      }
      const report = this.options.errorLog ?? console.error;
      report(`GraphQL read failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      return { status: 500, body: { errors: [{ message: 'The graph read failed.', extensions: { code: 'FAILED', path: '/query' } }] } };
    }
  }

  /**
   * The one read API answers products, fill status, runs, step changes and plans from the service that owns that
   * state (madarch-64o5.136 restore). The response keys follow the aliases the operation asked for.
   */
  private async fillServiceFields(operation: { readonly variables?: Readonly<Record<string, unknown>> }, document: DocumentNode | undefined, answer: { readonly status: number; readonly body: MessageBody }, service: { readonly products?: () => unknown }): Promise<{ readonly status: number; readonly body: MessageBody }> {
    const body = answer.body as Record<string, unknown>;
    if (answer.status !== 200 || body['errors'] !== undefined || document === undefined) return answer;
    const definition = document.definitions.find((one) => one.kind === Kind.OPERATION_DEFINITION);
    if (definition === undefined || definition.kind !== Kind.OPERATION_DEFINITION) return answer;
    const data = (body['data'] === null || typeof body['data'] !== 'object' ? {} : body['data']) as Record<string, unknown>;
    let filled = false;
    for (const selection of definition.selectionSet.selections) {
      if (selection.kind !== Kind.FIELD) continue;
      const name = selection.name.value;
      const key = selection.alias?.value ?? name;
      const argument = (wanted: string): unknown => {
        const held = selection.arguments?.find((one) => one.name.value === wanted);
        if (held === undefined) return undefined;
        return held.value.kind === Kind.VARIABLE ? operation.variables?.[held.value.name.value] : valueFromASTUntyped(held.value);
      };
      if (name === 'products') { data[key] = service.products === undefined ? null : service.products(); filled = true; continue; }
      if (name === 'fillStatus') { data[key] = await this.status(); filled = true; continue; }
      if (name === 'fillRuns') {
        const run = argument('run');
        data[key] = await this.fillRuns(typeof run === 'string' && run !== '' ? run : undefined);
        filled = true;
        continue;
      }
      if (name === 'fillStepChanges') {
        const run = argument('run');
        const step = argument('step');
        const cursor = argument('cursor');
        const page = typeof run === 'string' && run !== '' && typeof step === 'string' && step !== '' &&
          (cursor === undefined || cursor === null || (typeof cursor === 'string' && cursor.length <= 80))
          ? await this.fillRunStepChanges(run, step, cursor ?? undefined) : null;
        data[key] = page === 'stale' ? null : page;
        filled = true;
        continue;
      }
      if (name === 'fillPlan') {
        const selected = argument('selected');
        const pluginsOnly = argument('pluginsOnly');
        const kinds = Array.isArray(selected) ? selected.filter((one): one is string => typeof one === 'string') : [];
        data[key] = await this.describeFill(kinds, pluginsOnly === true);
        filled = true;
      }
    }
    return filled ? { status: answer.status, body: { ...body, data } } : answer;
  }

  /**
   * One entity's neighbourhood at a depth, read through the graph read layer inside one snapshot (decision 0036, sections
   * 7 and 8): what a rendered diagram is drawn from. The manifest and the templates are read in the same snapshot, so the
   * schema, the relations and the rows answer one revision.
   */
  async diagramNeighbourhood(id: string, depth: number, lang: string | undefined, first = 12): Promise<DiagramNeighbourhood | undefined> {
    const owner: DatabaseOwner = await this.open();
    await this.followStoreFill();
    return await owner.transaction('snapshot', async (tx) => {
      await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
        const sql = "SET LOCAL statement_timeout = '2000ms'";
        span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
        const result = await tx.query(sql);
        span.setAttribute('db.rows', result.rows.length);
        return result;
      });
      const manifest = await readPublishedManifest(tx);
      if (manifest === undefined) throw new WikiReadError(`${join(this.options.productFolder, KINDS_FILE)}:1: the graph holds no published manifest: open the product once so its catalogue is published`);
      const published = publishedManifestOf(manifest);
      // The templates are the graph's entities, read in this page's own snapshot (the owner's decision of 2026-11-15).
      const templates = await readPublishedTemplates(tx, manifest);
      const structure = structureRevisionOf(graphqlSchemaOf(published), templates.templates.templates);
      const context = new ReadContext(tx, manifest, published, this.options.productFolder, lang, structure, templates.templates, templates.files, new Map(templates.templates.templates.map((one) => [one.name, one.body])), templates.findings, async ask => {
        const result = await this.fileText(ask.repository, ask.path, { blob: ask.blob, from: ask.from, ...(ask.to === undefined ? {} : { to: ask.to }), ...(ask.fromColumn === undefined ? {} : { fromColumn: ask.fromColumn }) });
        return result === undefined ? undefined : { ...result };
      }, args => this.logs(args));
      return await context.diagramNeighbourhood(id, depth, lang, first);
    });
  }

  /** The local transport provisions its retained identity before exposing mutation tools. */
  async provisionAgentBinding(session: string): Promise<ProducerBinding> {
    const owner: DatabaseOwner = await this.open();
    const manifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
    if (!manifest) throw new WriteRefusal('the graph holds no published manifest');
    const who = whoIsTheUser(this.folder, undefined, { ...process.env, ...this.options.env });
    return await agentBinding(owner, withAssertionContract(writeContractOf(manifest)), session, who.ok ? who.identity.name : undefined);
  }

  /** Only the local host may opt the transport into decisions by its retained person. */
  async provisionPersonDecisionBinding(): Promise<ProducerBinding> {
    const owner: DatabaseOwner = await this.open();
    const manifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
    if (!manifest) throw new WriteRefusal('the graph holds no published manifest');
    const who = whoIsTheUser(this.folder, undefined, { ...process.env, ...this.options.env });
    return await personDecisionBinding(owner, withAssertionContract(writeContractOf(manifest)), who.ok ? who.identity.name : undefined);
  }

  /** An authenticated person's value-pinned decision uses the same durable fence and receipt as writes. */
  async resolveDispute(source: WriteSource, input: ResolveDisputeInput, operationKey: string, resolver: ProducerBinding): Promise<{ kind: string; uid?: string; written?: number }> {
    if (typeof operationKey !== 'string' || operationKey.length === 0) throw new WriteRefusal('operationKey must be nonempty text', 'operationKey');
    return await this.editGraph({ ...source, operationId: operationKey }, { kind: 'resolve-dispute', input }, resolver);
  }

  private async refreshInstructions(owner: DatabaseOwner, kind?: string): Promise<void> {
    const report = this.options.errorLog ?? console.error;
    try {
      const product = this.product();
      if ('message' in product || !await needsInstructionRefresh(owner, kind)) return;
      await refreshAgentInstructions(owner, product, storeDatabasePath(this.storeFolder()), report);
    } catch (error) {
      report(`${join(this.folder, 'AGENTS.md')}:1: could not refresh agent instructions: ${String(error)}`);
    }
  }

  private async editGraph(source: WriteSource, operation: Parameters<typeof executeManualOperation>[2], binding: ProducerBinding) {
    const owner = await this.open();
    const answer = await executeManualOperation(owner, source, operation, binding);
    await this.refreshInstructions(owner, answer.kind);
    return answer;
  }

  async decideDuplicates(source: WriteSource, operationKey: string, operation: Extract<ManualRequest, { kind: 'merge-duplicates' | 'unmerge' }>, resolver: ProducerBinding) {
    return await this.editGraph({ ...source, operationId: operationKey }, operation, resolver);
  }

  /** The published catalogue used to advertise and parse graph requests. */
  async requestContract(): Promise<GraphContract> {
    return (await this.requestCatalogue()).contract;
  }

  async requestCatalogue(): Promise<{ contract: GraphContract; revision: string }> {
    return await withSpan('graph.request-contract', {}, async () => {
      const owner = await this.open();
      return await owner.transaction('snapshot', async tx => {
        const published = await readPublishedManifestWithRevision(tx);
        if (published === undefined) throw new WriteRefusal('the graph holds no published catalogue', 'kind', 409);
        return { contract: writeContractOf(published.manifest), revision: published.revision };
      });
    });
  }

  private graphReader?: { owner: DatabaseOwner; read: ReturnType<typeof productGraphRead> };

  async sharedGraphRead() {
    const owner = await this.open();
    if (this.graphReader?.owner === owner) return this.graphReader.read;
    const read = productGraphRead({
      owner,
      folder: this.folder,
      fileTextQueue: async () => await this.fileTextQueue(),
      requestMissingIndex: true,
    });
    this.graphReader = { owner, read };
    return read;
  }

  async developmentRead(request: DevelopmentRequest) {
    const owner = await this.open();
    return await owner.transaction('snapshot', async tx => {
      const published = await readPublishedManifestWithRevision(tx);
      if (published === undefined) throw new GraphRefusal('/contractVersion', 'a published catalogue', request.contractVersion, 'CONTRACT_CONFLICT');
      const { manifest, revision } = published;
      const read = ReadContext.forDevelopment(tx, manifest, publishedManifestOf(manifest), this.folder, request.lang);
      return await readDevelopment(read, manifest, revision, request);
    });
  }

  /** The agent's opinion of an entity's fields: the entity is created when its key names none. */
  async putEntity(source: WriteSource, input: { readonly kind: string; readonly key?: unknown; readonly keyEdges?: unknown; readonly id?: string; readonly values: unknown; readonly evidence: unknown; readonly words?: string }, options: { readonly hostBinding: ProducerBinding; readonly preconditions?: readonly { readonly uid: string; readonly recordedSequence: string }[]; readonly contractVersion?: string }): Promise<{ kind: string; key?: Record<string, unknown>; uid?: string; written?: number }> {
    return await this.editGraph(source, { kind: 'put-entity', input, preconditions: options.preconditions, contractVersion: options.contractVersion }, options.hostBinding);
  }

  /** The agent's opinion of an edge and its attributes. */
  async putEdge(source: WriteSource, input: { readonly kind: string; readonly from: unknown; readonly to: unknown; readonly discriminator?: string; readonly values?: unknown; readonly evidence: unknown; readonly words?: string }, options: { readonly hostBinding: ProducerBinding; readonly preconditions?: readonly { readonly uid: string; readonly recordedSequence: string }[]; readonly contractVersion?: string }): Promise<{ kind: string; written?: number; retracted?: boolean }> {
    return await this.editGraph(source, { kind: 'put-edge', input, preconditions: options.preconditions, contractVersion: options.contractVersion }, options.hostBinding);
  }

  /** Closes only this agent's own open opinions of an entity, of the fields it names, or of an edge. */
  async retract(source: WriteSource, input: { readonly entity?: unknown; readonly edge?: unknown; readonly evidence: unknown; readonly words?: string }, options: { readonly hostBinding: ProducerBinding; readonly preconditions?: readonly { readonly uid: string; readonly recordedSequence: string }[]; readonly contractVersion?: string }): Promise<{ kind: string; retracted?: boolean; written?: number }> {
    return await this.editGraph(source, { kind: 'retract', input, preconditions: options.preconditions, contractVersion: options.contractVersion }, options.hostBinding);
  }

  async declaredRoles(): Promise<string[]> {
    const product = this.product();
    if ('message' in product) return [];
    const read = await this.manifestRead(product.folder);
    return read.present ? [...read.manifest.roles.keys()] : [];
  }

  /** Starts the reader in the background, so the first page a person opens does not wait for it to start. */
  warm(): void {
    if (this.closed || this.opening !== undefined) return;
    void this.warmReader();
  }

  /**
   * The reader's warm-up: the manifest as the graph holds it, and the templates. Every page is drawn in a worker of the
   * product's own (madarch-u3vw.1; madarch-64o5.3: the engine holds no template of its own to draw a page with), started
   * here, so the first page a reader opens does not pay the process's start.
   */
  private async warmReader(): Promise<void> {
    const product = this.product();
    if ('message' in product) return;
    await this.open(true).catch(() => undefined);

  }

  /** Gives back the reader of a product nobody is reading, unless a fill is under way or a page still listens. */
  private async closeIfIdle(): Promise<void> {
    // A page that is open holds the reader: its stream asks nothing, so its last request may be hours old, and the store's
    // wake and the reader that answers it live exactly as long as the pages that listen (ALX-2181).
    if (this.closed || this.running !== undefined || this.listeners.size > 0 || this.storeOpening === undefined || Date.now() - this.lastUse < READER_IDLE_MS) return;
    const held = this.storeOpening;
    await this.swapping.catch(() => undefined);
    if (this.storeOpening !== held) return;
    this.reader = undefined;
    this.fillStateMemo = undefined;
    this.fillRunListMemo = undefined;
    this.fillRunDetailMemo?.clear();
    this.fillRunStepHistoryMemo?.clear();
    this.fillPlanForecastMemo?.clear();
    this.opening = undefined;
    // The observation and the reader it reads through are one lifetime: a listener left behind a closed reader would
    // wake nobody and hand its pages the revision of a store this process no longer reads.
    await this.stopChangeWatch();
    // The store's fill-run queue is opened on this reader's owner and asks it for statements on pg-boss's own
    // timer: it stops before the owner it borrows closes (madarch-8bdc.12), or the timer throws into the process.
    const queue = this.fillQueue;
    this.fillQueue = undefined;
    if (queue !== undefined) await queue.stop().catch(() => undefined);
    this.storeOpening = undefined;
    await held.then((owner) => owner?.close()).catch(() => undefined);
  }

  /**
   * The repositories the graph holds, and the commit each is as-is at: the graph's own answer, never a pin table of the
   * fill's. The fill's operational counts are not product data; what a page states of a repository is read from the
   * repository entity and its as-is edge (madarch-hsqs stage A).
   */
  private async loadPins(owner: DatabaseOwner): Promise<void> {
    // A product whose manifest links no repository has no repository fact to read, and asking the graph for one without
    // a repository bound is a read the manifest's binding refuses: the answer is no pin, stated without a failing read
    // (ALX-2067, finding 7: a product with empty `repos:`).
    const before = await readStoreStamp(owner);
    if (this.pinSnapshot?.owner === owner && this.pinSnapshot.stamp === before) return;
    const seq = this.reader?.seq;
    const manifest = (await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx, {}, this.publishedManifests)))?.manifest;
    if (manifest?.productIdentity === undefined || manifest.productIdentity.repos.length === 0) {
      this.replacePins([]);
      return;
    }
    const held = await repositoryPins(owner, manifest).catch((error: unknown) => {
      // A store that cannot answer is said, never read as "this product has no repository".
      this.options.errorLog?.(`the knowledge wiki could not read the repositories of ${this.options.productFolder}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    });
    if (held === undefined) { this.pinSnapshot = undefined; this.replacePins([]); return; }
    this.replacePins(held.map(({ commitDate, historyWindow: _historyWindow, ...pin }) => ({ ...pin,
      effectiveTime: commitDate ?? new Date().toISOString(),
    })));
    if (await readStoreStamp(owner) === before) {
      const window = held[0]?.historyWindow;
      const history = window === undefined ? undefined : {
        ...window, counts: new Map(held.map(pin => [Number(pin.scope), pin.commits])),
      };
      this.pinSnapshot = {owner, stamp: before, manifest, ...(history === undefined ? {} : {history})};
      // This pin read already checked the catalogue of this revision.
      if (seq !== undefined && this.reader?.owner === owner && this.reader.seq === seq && this.storeStamp === before) {
        this.manifestMemo = {seq, folder: this.folder, read: {present: true, manifest}};
      }
    }
  }

  private replacePins(pins:readonly RepositoryPin[]):void {
    this.pinSnapshot = undefined;
    this.pins.clear();
    for(const pin of pins) this.pins.set(pin.name,pin);
  }

  /**
   * A fill announced a publication (madarch-8bdc.9): the store is read again — its pins, and the numbers the next answer
   * states — and the generation the numbers are cached under moves, so the answer after the notice carries what the run
   * published. The reads of a request already under way stand: each of them is a transaction of its own.
   */
  private published(pins: readonly RepositoryPin[] | undefined): Promise<void> {
    const work = this.swapping.then(async () => {
      if (this.closed) return;
      const owner: DatabaseOwner = await this.open();
      this.generation += 1;
      this.kindCountsCache.clear();
      this.problemsCache.clear();
      this.problemsSummaryCache = undefined; this.problemsGroupPageCache.clear();
      this.reader = { owner, seq: this.generation };
      // What the repositories were filled to is read with the graph: a source is read at the commit the graph it is
      // shown beside was filled from.
      if (pins === undefined) await this.loadPins(owner);
      else this.replacePins(pins);
    });
    this.swapping = work.catch(() => undefined);
    return work;
  }

  /** The valid time reads are made at: now, or the last commit read when a repository's dates stand after the clock. */
  private validAt = (): string => {
    const now = this.options.now?.() ?? new Date();
    let bestMs = now.getTime();
    let best = now.toISOString();
    for (const pin of this.pins.values()) {
      const ms = Date.parse(pin.effectiveTime);
      if (Number.isFinite(ms) && ms > bestMs) {
        bestMs = ms;
        best = new Date(ms).toISOString();
      }
    }
    return best;
  };

  /**
   * What the wiki's change stream (`/api/events`) is told: a revision that moves
   * after each commit the fill reads and with each change of the fill's state, and
   * a notice for the stream to ask at once.
   *
   * Since ALX-2181 the revisions are split by scope and the wake comes from the store's own commit path: `watch()`
   * opens one `LISTEN` connection for the pages that are open (`src/graph/change-notifications.ts`), a commit the
   * writer makes in any process wakes it, and the notice names which of `catalogue`, `fact` and `run` moved. A
   * notice is a signal: the page reads the graph's own revisions and the bounded deltas it holds after its cursor.
   */
  readonly changes: {
    revision(): string;
    subscribe(listener: (notice: ChangeNotice) => void): () => void;
    /** The scope revisions the store stands at, for a stream's opening notice. */
    revisions(): Readonly<Record<ChangeScope, string>>;
    /** Starts the store's wake for the pages that are open; one listener per product, and no connection until asked. */
    watch(): Promise<void>;
  } = {
    revision: () => (this.revision === 0 ? '' : String(this.revision)),
    subscribe: (listener) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
        // The observation lasts exactly as long as a page listens (ALX-2181): the last page leaving stops the store's
        // wake, so a product nobody reads holds neither a connection nor a timer, and the next page's stream opens it.
        if (this.listeners.size === 0) void this.stopChangeWatch();
      };
    },
    revisions: () => ({ ...this.scopeRevisions }),
    watch: async (): Promise<void> => {
      await this.startChangeWatch();
      // A stream that opens on a listener that already stood compares the store with what this process last told: a
      // commit that landed while no page listened is named by the store, never by a wake that nothing heard.
      await this.resyncStoreRevisions();
    },
  };

  private notify(notice: Omit<ChangeNotice, 'revision'> = { structure: true, catalogue: this.scopeStamp() }): void {
    this.revision += 1;
    // A notice that names a scope's revision records it as the scope's own: the next opening notice answers it.
    for (const scope of CHANGE_SCOPES) {
      const moved = notice[scope];
      if (moved !== undefined) this.scopeRevisions[scope] = moved;
    }
    const full: ChangeNotice = { revision: String(this.revision), ...notice };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch {
        // a listener that fails is its own stream's problem
      }
    }
  }

  /** A notice stays distinct even when consecutive wakes read the same latest store stamp. */
  private scopeStamp(): string {
    return `${this.storeStamp ?? '-'}:${String(this.revision + 1)}`;
  }

  private notifyRun(): void {
    this.notify({ run: this.scopeStamp() });
  }

  fillState(): FillState {
    return this.fill;
  }

  /**
   * Starts the store's wake for the pages that are open (ALX-2181). One `LISTEN` connection per product, opened with the
   * first page's stream and stopped with the last page's; a commit the writer makes in any process — the fill child, a
   * CLI, a second server — wakes it, and the notice names the scopes that moved. No timer stands anywhere: a page that
   * shows nothing new reads nothing.
   */
  private startChangeWatch(): Promise<void> {
    if (this.changeListener !== undefined) return Promise.resolve();
    if (this.changeWatch !== undefined) return this.changeWatch;
    if (this.closed) return Promise.resolve();
    this.changeWatch = this.openChangeWatch().catch(() => undefined).finally(() => { this.changeWatch = undefined; });
    return this.changeWatch;
  }

  private async openChangeWatch(): Promise<void> {
    // The wake belongs to the work that opened the observation, never to whichever trace is open when a commit lands.
    const trace = traceContext();
    try {
      await this.open();
    } catch (error) {
      // A store that cannot be opened answers no page either, and a page that is already open must not be left on a
      // stream that hears nothing: the wake is asked for again until the store answers, and never for no listener.
      this.options.errorLog?.(`the knowledge wiki could not open the store of ${this.options.productFolder} to hear its commits: ${error instanceof Error ? error.message : String(error)}`);
      this.scheduleWatchRetry();
      return;
    }
    if (this.closed) return;
    let listener: ChangeListener;
    try {
      const store = this.storeFolder();
      const endpoint = clusterEndpoint(clusterPaths(storeDatabasePath(store)).socketDir);
      listener = await listenForGraphChanges({ ...endpoint, user: CLUSTER_USER, database: 'madarch', application_name: 'madarch-wiki-watch' }, (scopes, kinds) => { withTraceContext(trace, () => { this.applyStoreChange(scopes, kinds); }); }, {
        onListening: async () => { await withTraceContext(trace, () => this.resyncStoreRevisions(true)); },
      });
    } catch (error) {
      this.options.errorLog?.(`the knowledge wiki could not hear the commits of ${this.options.productFolder}: ${error instanceof Error ? error.message : String(error)}`);
      this.scheduleWatchRetry();
      return;
    }
    if (this.closed || this.listeners.size === 0) {
      await listener.close().catch(() => undefined);
      return;
    }
    this.changeListener = listener;
  }

  /** The store was not ready when the wake was asked for: it is asked for again while a page is open. */
  private scheduleWatchRetry(): void {
    if (this.closed || this.changeRetry !== undefined || this.listeners.size === 0) return;
    this.changeWatchNeedsRefresh = true;
    this.changeRetry = setTimeout(() => {
      this.changeRetry = undefined;
      void this.startChangeWatch();
    }, WATCH_RETRY_MS);
    this.changeRetry.unref?.();
  }

  /** Stops the store's wake: the last page that listened left, and the observation lives exactly as long as they do. */
  private async stopChangeWatch(): Promise<void> {
    this.changeWatchNeedsRefresh = false;
    if (this.changeRetry !== undefined) { clearTimeout(this.changeRetry); this.changeRetry = undefined; }
    const held = this.changeListener;
    if (held === undefined) return;
    this.changeListener = undefined;
    await held.close().catch(() => undefined);
  }

  /**
   * One wake, applied once (ALX-2181): the notification names the scopes a committed publication moved and the kinds it
   * wrote, and the revision the store now stands at is read once. A wake that arrives while one is applied waits behind
   * it as one repeat, so a burst of commits costs at most two reads of the store's one stamp; the repeat keeps the kinds
   * of every wake it waited behind, and one wake that stated none leaves the repeat's list unstated (ALX-3478).
   */
  private applyStoreChange(scopes: readonly ChangeScope[], kinds?: readonly string[]): void {
    if (this.closed) return;
    const waiting = this.changeDirty;
    const merged = new Set<ChangeScope>([...(waiting?.scopes ?? []), ...scopes]);
    // Every kind the waits behind stated, and none at all when one of them stated none: a shortened list is no list.
    const stated = waiting === undefined ? kinds : waiting.kinds === undefined || kinds === undefined ? undefined : [...new Set([...waiting.kinds, ...kinds])];
    if (this.changeApplying) { this.changeDirty = { scopes: [...merged], ...(stated === undefined ? {} : { kinds: stated }) }; return; }
    this.changeDirty = undefined;
    this.changeApplying = true;
    void this.wakeStore(merged, stated)
      .catch(() => undefined)
      .finally(() => {
        this.changeApplying = false;
        const again = this.changeDirty;
        this.changeDirty = undefined;
        if (again !== undefined && again.scopes.length > 0 && !this.closed) this.applyStoreChange(again.scopes, again.kinds);
      });
  }

  /**
   * The wake's own work, and nothing beside it: one read of the store's stamp, the invalidation a movement causes, and —
   * only for a fact movement — the unit publications committed after the cursor this process already told. The kinds the
   * notice names are the ones the store's own wake stated for this movement, so a page may read them as the whole list
   * (ALX-3478); a movement the wake stated no kinds for is told without them, and a page reads every kind it shows. The
   * run's history, the repositories' pins and the templates are read by the requests that show them, never here; a product
   * with no page open reads nothing at all, and its next request catches up in `followStoreFill`.
   */
  private async wakeStore(scopes: ReadonlySet<ChangeScope>, kinds?: readonly string[]): Promise<void> {
    const owner = this.reader?.owner;
    if (this.closed || this.listeners.size === 0 || owner === undefined) return;
    const stamp = await readStoreStamp(owner).catch(() => undefined);
    if (stamp === undefined || this.reader?.owner !== owner || this.listeners.size === 0) return;
    this.adoptStoreStamp(owner, stamp);
    if (newerStoreStamp(stamp, this.announcedStoreStamp)) this.announcedStoreStamp = stamp;
    let facts: number | undefined;
    // A fact-only commit already wakes the run page. Progress notices describe unit publications,
    // which also move the run scope, so an incremental batch need not read the publication journal.
    if (scopes.has('fact') && scopes.has('run')) {
      const product = this.product();
      const runId = 'message' in product ? null : await readActiveRunId(owner, product.name).catch(() => null);
      facts = runId === null ? undefined : await this.announceUnitPublications(runId).catch(() => undefined);
    }
    this.notifyScopes([...scopes], { ...(kinds === undefined || kinds.length === 0 ? {} : { kinds }), ...(facts === undefined || facts === 0 ? {} : { facts }) });
  }

  /**
   * The store's own revision, adopted once: every answer derived from an older one is dropped, and the reads that follow
   * are made under the revision they name. It is the store's global stamp, so a request that comes later reads no state
   * twice — the notice is the signal, the request reads the graph.
   */
  private adoptStoreStamp(owner: DatabaseOwner, stamp: string): boolean {
    // An older wake can finish after a request has already adopted a later commit.
    if (!newerStoreStamp(stamp, this.storeStamp)) return false;
    this.storeStamp = stamp;
    this.generation += 1;
    this.kindCountsCache.clear();
    this.countsMemo = undefined;
    this.reader = { owner, seq: this.generation };
    return true;
  }

  /**
   * The store against what this process last told its pages (ALX-2181): a commit that landed while nothing listened — or
   * before the first `LISTEN` stood — raised its wake into the void, and the store never repeats it, so the revision is
   * compared on every (re)connection. Which scope moved is not recorded anywhere the wake did not name it, so an
   * unexplained movement widens every scope: a page reads again, which is what not knowing costs, never staleness.
   */
  private async resyncStoreRevisions(listening = false): Promise<void> {
    const owner = this.reader?.owner;
    if (this.closed || owner === undefined || this.listeners.size === 0) return;
    const stamp = await readStoreStamp(owner).catch(() => undefined);
    if (stamp === undefined || this.closed || this.reader?.owner !== owner || this.listeners.size === 0) return;
    // Reopening a cold reader can adopt the new stamp before LISTEN. Pages that waited still need a refresh.
    const refresh = listening && this.changeWatchNeedsRefresh;
    const newer = newerStoreStamp(stamp, this.announcedStoreStamp);
    if (!newer && !refresh) return;
    if (refresh) this.changeWatchNeedsRefresh = false;
    this.adoptStoreStamp(owner, stamp);
    if (newer) this.announcedStoreStamp = stamp;
    this.notifyScopes(CHANGE_SCOPES);
  }

  /** One notice naming these scopes at the revision the store stands at; a store this process has not read names nothing. */
  private notifyScopes(scopes: Iterable<ChangeScope>, extra: Omit<ChangeNotice, 'revision'> = {}): void {
    const stamp = this.storeStamp ?? '';
    if (stamp === '' || this.reader === undefined) return;
    const revisions: Partial<Record<ChangeScope, string>> = {};
    for (const scope of scopes) revisions[scope] = this.scopeStamp();
    if (Object.keys(revisions).length === 0) return;
    this.notify({ ...extra, ...revisions });
  }

  /** The names and checkouts of the repositories the manifest declares. */
  private repositories(product: ProductIdentity | undefined): { name: string; path: string; present: boolean }[] {
    if (product === undefined) return [];
    return product.repos.map((repo) => {
      const path = join(product.folder, 'repos', repo.name);
      return { name: repo.name, path, present: existsSync(join(path, '.git')) || existsSync(join(path, 'HEAD')) };
    });
  }

  // ---- pausing and stopping a run (madarch-m38l.17) --------------------------------------

  /**
   * A person's «Пауза»: the page being written and the commit being read are finished, and the run ends before the next
   * one. Pausing a run that is already paused changes nothing, so the press is safe to repeat. The pause is kept beside
   * the store, so a server that starts again shows the same paused run.
   */
  async pauseRun(): Promise<{ ok: true; fill: FillState; writer: WriterState } | { ok: false; status: 409; message: string }> {
    if (this.fill.state === 'paused' || this.writer.state === 'paused') return { ok: true, fill: this.fill, writer: this.writer };
    // A run that is being stopped is on its way out: it stands at no page boundary to be taken up from.
    if (this.stopAsked) return { ok: false, status: 409, message: 'this run is being stopped: there is nothing to pause' };
    if (this.running === undefined) return { ok: false, status: 409, message: 'no fill of this product is running: there is nothing to pause' };
    const paused = await this.controlPause();
    if (paused === undefined || !paused.ok) return { ok: false, status: 409, message: paused?.message ?? 'no fill of this product is running: there is nothing to pause' };
    this.fill = { ...this.fill, state: 'paused', runPhase: 'paused' };
    this.notifyRun();
    return { ok: true, fill: this.fill, writer: this.writer };
  }

  /**
   * A person's «Остановить»: the run ends now. Without `confirm` the press is refused, and the refusal counts the pages
   * this run already rewrote and says that they stay. A paused run ends at once, since no worker is writing for it; a
   * running one is told to stop and is killed if it does not end within the grace a closing store is given.
   */
  async stopRun(options: { confirm?: boolean } = {}): Promise<{ ok: true; fill: FillState; writer: WriterState } | { ok: false; status: number; message: string }> {
    const run = this.fillRun;
    if (run === undefined) return await this.stopStoredRun(options.confirm === true);
    if (options.confirm !== true) {
      const written = this.writer.units.filter((unit) => unit.state === 'written').length;
      return {
        ok: false,
        status: 409,
        message: `stopping ends the run now: ${written} page${written === 1 ? '' : 's'} ${written === 1 ? 'has' : 'have'} already been rewritten by this run and ${written === 1 ? 'stays as it is' : 'stay as they are'}; the page being written now stays as it was before the run`,
      };
    }
    const stopped = await this.stopInlineRun(run);
    if (!stopped.ok) return stopped;
    return { ok: true, fill: this.fill, writer: this.writer };
  }

  private async stopInlineRun(run: KnowledgeFillRun) {
    const stopped = await run.control('stop');
    if (!stopped.ok) return { ok: false as const, status: 409, message: stopped.message ?? 'no fill of this product is running: there is nothing to stop' };
    this.stopAsked = true;
    this.pausedRun = undefined;
    this.notifyRun();
    return { ok: true as const, runId: run.runId };
  }

  /**
   * The chain names the persisted run to stop. Before the chain takes a new request, only the API that pressed it knows
   * its identity; never infer it from the newest history row, which can be an unrelated or refused request.
   */
  private async stopStoredRun(confirm: boolean): Promise<{ ok: true; fill: FillState; writer: WriterState } | { ok: false; status: number; message: string }> {
    const owner: DatabaseOwner = await this.open();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const { chain, runs } = (await this.productFillState(owner, product.name)).snapshot;
    const runId = chain?.state === 'active' ? chain.context.activeRunId
      : this.running === undefined ? undefined : this.fillRunId;
    const run = runs.find((candidate) => candidate.runId === runId);
    if (run === undefined || !STOPPABLE_RUN_STATES.includes(run.state)) return { ok: false, status: 409, message: 'no fill of this product is running: there is nothing to stop' };
    if (!confirm) {
      // The first press counts what the run already published: its record says how many units it published, and those stay.
      const written = await readRunPublicationCount(owner, run.runId);
      return {
        ok: false,
        status: 409,
        message: `stopping ends the run now: ${written} page${written === 1 ? '' : 's'} ${written === 1 ? 'has' : 'have'} already been rewritten by this run and ${written === 1 ? 'stays as it is' : 'stay as they are'}; the page being written now stays as it was before the run`,
      };
    }
    const stopped = await this.controlFillRun(run.runId, 'stop');
    if (!stopped.ok) return { ok: false, status: stopped.status, message: stopped.message };
    // A pause this process only read back described the run the store just ended: taking it off the store keeps
    // «Продолжить» from resuming a run that is over — and the mark of the press keeps a late pause from being read as one.
    if ((this.fillRunId === run.runId || ('runId' in this.fill && this.fill.runId === run.runId))
      && (this.fill.state === 'paused' || this.writer.state === 'paused')) {
      this.stopAsked = true;
      this.pausedRun = undefined;
      this.clearPause();
    }
    // What the press changed is the store's own answer: the run the fill holds reads the stop before its next step.
    await this.followStoreFill().catch(() => undefined);
    this.notifyRun();
    return { ok: true, fill: this.fill, writer: this.writer };
  }

  /** The inline runner takes Pause itself; a queued runner reads it from the store. */
  private async controlPause(): Promise<{ readonly ok: boolean; readonly message?: string }> {
    if (this.fillRun !== undefined) return await this.fillRun.control('pause');
    if (this.fillRunId === undefined) return { ok: false, message: 'no fill of this product is running: there is nothing to do' };
    return await this.controlFillRun(this.fillRunId, 'pause');
  }

  /** The declared repositories whose checkout holds no commit yet: what a fill says it could not read. */
  private async unreadOf(): Promise<{ repository: string; path: string; reason: string }[]> {
    const owner = this.reader?.owner;
    const manifest = owner === undefined ? undefined : await readPublishedManifest(owner);
    return this.repositories(manifest?.productIdentity)
      .filter((repo) => repo.present)
      .filter((repo) => headCommitOf(repo.path) === undefined)
      .map((repo) => ({ repository: repo.name, path: repo.path, reason: 'the checkout holds no commit yet' }));
  }

  /** The file a paused run is kept in, beside the store whose pages it was writing. */
  private pauseFile(): string {
    return join(this.storeFolder(), 'pause.json');
  }



  /** Takes the pause off the store: the run it described was taken up or ended. A failure is logged. */
  private clearPause(): void {
    try {
      withSpanSync('fs.remove', { 'file.path': this.pauseFile() }, () => rmSync(this.pauseFile(), { force: true }));
    } catch (error) {
      this.options.errorLog?.(`the knowledge wiki could not take the pause off ${this.storeFolder()}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Reads the pause a previous server left beside the store: the run stands at the page it stopped before, with the pages
   * this run already wrote, so «Продолжить» takes up the next page and not the page that stands. Read once, and only
   * while neither the fill nor the writer has a run of its own; a pause file that cannot be read is no pause.
   */
  private restorePause(): void {
    if (this.pauseRestored) return;
    this.pauseRestored = true;
    if (this.fill.state !== 'idle' || this.writer.state !== 'idle' || this.running !== undefined) return;
    let kept: { fill?: unknown; writer?: unknown; run?: unknown };
    try {
      kept = JSON.parse(withSpanSync('fs.read', { 'file.path': this.pauseFile() }, (span) => { const result = readFileSync(this.pauseFile(), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(result)); return result; })) as { fill?: unknown; writer?: unknown; run?: unknown };
    } catch {
      return;
    }
    const fill = kept.fill as FillState | undefined;
    const writer = kept.writer as WriterState | undefined;
    if (fill?.state !== 'paused' && writer?.state !== 'paused') return;
    if (writer === undefined || !Array.isArray(writer.units)) return;
    if (fill?.state === 'paused') this.fill = fill;
    this.writer = writer;
    const run = kept.run as PausedRun | undefined;
    if (run !== undefined && typeof run.language === 'string' && typeof run.languageChanged === 'boolean' && typeof run.languageFrom === 'string' && Array.isArray(run.completedPages)) {
      this.pausedRun = run;
    }
  }

  // ---- the fill --------------------------------------------------------------------------

  /** Prepares a selected fill using one graph snapshot for scope, rules and applicability. */
  async resolveFillTargets(selected: readonly string[] | undefined, pluginsOnly: boolean, vertex?: string, signal?: AbortSignal, retries?: number) {
    const publication = await waitForManifestPublication(this.folder, signal);
    if (publication?.status === 'failed') throw new WikiReadError('The catalogue could not be published: ' + publication.message);
    const owner = await this.open(true);
    return await owner.transaction('snapshot', async tx => {
      const published = await readPublishedManifestWithRevision(tx);
      if (published === undefined) return undefined;
      const prepared = await this.prepareSelectedFill(tx, published.manifest, selected, pluginsOnly, vertex, retries);
      return prepared.ok ? { ...prepared, revision: published.revision } : prepared;
    });
  }

  private async prepareSelectedFill(tx: OuterTransaction, manifest: KindsManifest, selected: readonly string[] | undefined, pluginsOnly: boolean, vertex?: string, retries?: number) {
    const targets = readFillTargets(manifest, { entities: selected ?? (vertex === undefined ? [...manifest.kinds.keys()] : []), vertex }, pluginsOnly);
    if (!targets.ok) return targets;
    const { order, entries } = targets.targets;
    const requested = entries.filter(entry => entry.reason === 'requested').map(entry => entry.kind);
    const marks = await readApplicability(tx, writeContractOf(manifest), applicabilitySnapshotOf(manifest));
    return { ...targets, plan: fillPlanView(manifest, this.folder, order, requested, entries, pluginsOnly, marks, { vertex: targets.targets.vertex, retries }) };
  }

  /**
   * The plan one press of these kinds runs, before any unit does (madarch-64o5.63): which plugin fills which field, which
   * fields are the agent's, and which kinds the manifest holds no producer for. The fill route answers it, and a press
   * that names kinds the plan leaves to an agent stops here with the same words.
   */
  async fillPlan(
    selected: readonly string[] | undefined, pluginsOnly = false, signal?: AbortSignal, vertex?: string,
    options: FillPlanOptions = {},
  ): Promise<ConfirmableFillPlan> {
    const prepared = await this.prepareFillPlan(selected, pluginsOnly, signal, vertex, options);
    return (await this.forecastFillPlan(prepared)).view;
  }

  private async forecastFillPlan(prepared: Awaited<ReturnType<KnowledgeProduct['prepareFillPlan']>>): Promise<Awaited<ReturnType<KnowledgeProduct['prepareFillPlan']>>> {
    const { admission, view, manifest } = prepared;
    if (view.steps.length === 0) return prepared;
    const database = await this.open(true);
    const adapterRevision = admission.executor.agent === null ? undefined : fillAdapterRevision(admission.executor.agent, this.env);
    const stamp = await readStoreStamp(database);
    const previewInputs = readFillPreviewInputs(this.folder, manifest, admission);
    const { pinsKey } = previewInputs;
    const cacheKey = `${admission.planDigest}:${adapterRevision ?? ''}`;
    const cache = (this.fillPlanForecastMemo ??= new Map());
    const cached = cache.get(cacheKey);
    if (cached?.owner === database && cached.pinsKey === pinsKey && stampAtLeast(cached.stamp, stamp)) {
      return await cached.pending;
    }
    const pending = (async () => {
      const steps = await previewStagesFill(this.folder, database, admission, view.steps, adapterRevision, manifest, previewInputs);
      // Record the admission-time forecast alongside the roots. The plan digest still describes the execution inputs.
      const forecasts = new Map(steps.map(step => [step.stepKey, step.forecast]));
      const definitions = admission.steps.map(step => {
        const forecast = forecasts.get(fillStepKey(step.stage, step.id));
        return forecast === undefined ? step : { ...step, forecast };
      });
      return { ...prepared, view: { ...view, steps }, admission: { ...admission, steps: definitions } };
    })();
    const memo = { owner: database, stamp, pinsKey, pending };
    const existing = cache.get(cacheKey);
    if (existing === undefined || existing.owner !== database || existing.pinsKey !== pinsKey || !stampAtLeast(existing.stamp, stamp)) {
      if (cache.size >= 8 && !cache.has(cacheKey)) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(cacheKey, memo);
    }
    try {
      return await pending;
    } catch (error) {
      if (cache.get(cacheKey) === memo) cache.delete(cacheKey);
      throw error;
    }
  }

  async describeFill(selected: readonly string[] | undefined, pluginsOnly: boolean, signal?: AbortSignal, vertex?: string, retries?: number) {
    const input = await this.readFillPlanInput(signal);
    return describeFillPlan(input.manifest, input.folder, selected, vertex, pluginsOnly, input.marks, retries);
  }

  private async readFillPlanInput(signal?: AbortSignal) {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const publication = await waitForManifestPublication(this.folder, signal);
    if (publication?.status === 'failed') throw new WikiReadError(`The catalogue could not be published: ${publication.message}`);
    const owner = await this.open(true);
    return await owner.transaction('snapshot', async tx => {
      const published = await readPublishedManifestWithRevision(tx);
      if (published === undefined) throw new FillPlanConflict(join(product.folder, KINDS_FILE) + ':1: the graph holds no published catalogue');
      const { manifest, revision, recordedThrough } = published;
      const point = { revision, at: await publishedManifestInstant(tx), recordedThrough };
      const marks = await readApplicability(tx, writeContractOf(manifest), applicabilitySnapshotOf(manifest));
      return { folder: product.folder, manifest, point, marks };
    });
  }

  private async prepareFillPlan(
    selected: readonly string[] | undefined, pluginsOnly: boolean, signal: AbortSignal | undefined,
    vertex: string | undefined, options: FillPlanOptions,
  ) {
    const { folder, manifest, point, marks } = await this.readFillPlanInput(signal);
    try {
      const saved = pluginsOnly || options.agent === null ? undefined : savedWritingAgent(this.storeFolder());
      const agent = pluginsOnly ? null : options.agent === undefined ? saved?.agent ?? null : options.agent;
      if (agent !== null && adapterOf(agent) === undefined) {
        throw new FillPlanConflict(`${here()}: unknown agent ${JSON.stringify(agent)}. Choose one of ${WRITER_AGENTS.join(', ')}.`);
      }
      const defaults = saved?.agent === agent ? saved : undefined;
      let model = agent === null ? null : options.model ?? defaults?.model ?? null;
      let reasoning = agent === null ? null : options.reasoning ?? defaults?.reasoning ?? null;
      let reasoningUnavailable = false;
      if (agent !== null && (model === null || reasoning === null)) {
        const result = await this.agentChoicesFor(agent, model === null);
        if (!result.ok && model === null) throw new FillPlanConflict(result.message);
        if (result.ok) {
          model ??= result.choices.model?.current ?? null;
          if (model === null) throw new FillPlanConflict(`Agent ${agent} did not report a default model. Choose a model before confirming the plan.`);
          reasoningUnavailable = reasoning === null && result.choices.reasoning === null;
          if (reasoning === null && result.choices.model?.current === model) reasoning = result.choices.reasoning?.current ?? null;
        }
      }
      const prepared = prepareFillAdmission({
        folder, commit: headCommitOf(folder)?.commit, manifest, selected, vertex, pluginsOnly, marks,
        executor: { agent, model, reasoning }, reasoningUnavailable,
        settings: {
          language: options.language ?? manifest.language ?? 'en',
          tokenCap: options.tokenCap, maxUnits: options.maxUnits, retries: options.retries,
        },
      });
      return { ...prepared, admission: { ...prepared.admission, manifestPoint: point }, manifest, point };
    } catch (error) {
      if (error instanceof InvalidFillSelection || error instanceof FillPlanConflict) throw error;
      throw new FillPlanConflict(error instanceof Error ? error.message : String(error));
    }
  }

  private startingFill = false;

  /** Starts the fill if none is running; the answer says whether it started and why not. */
  async startFill(options: StartFillOptions = {}): Promise<StartFillResult> {
    if (this.startingFill) return { started: false, message: 'a fill of this product is already starting', fill: this.fill };
    this.startingFill = true;
    try {
      return await this.admitFill(options);
    } finally {
      this.startingFill = false;
    }
  }

  private async queuedFillHasSettled(): Promise<boolean> {
    const { fillQueue, fillRunId } = this;
    const owner = this.reader?.owner;
    if (fillQueue === undefined || fillRunId === undefined || owner === undefined) return false;
    const product = this.product();
    if ('message' in product) return false;
    // The fill process publishes its end before settling the job. Both writes must be visible before
    // treating the API's running state as stale.
    const state = await fillQueue.runJobState(FILL_RUN_QUEUE, product.folder, fillRunId).catch(() => undefined);
    if (state !== 'finished') return false;
    return await readFillEnd(owner, fillRunId).catch(() => null) !== null;
  }

  private async admitFill(options: StartFillOptions): Promise<StartFillResult> {
    let confirmed: Awaited<ReturnType<KnowledgeProduct['prepareFillPlan']>> | undefined;
    if (options.planDigest !== undefined) {
      try {
        const prepared = await this.prepareFillPlan(options.selected, options.pluginsOnly === true, options.signal, options.vertex, options);
        if (prepared.admission.planDigest !== options.planDigest) throw new FillPlanChanged('The selection, inputs or executor changed.');
        confirmed = await this.forecastFillPlan(prepared);
        options = { ...options, targets: confirmed.admission.targets };
      } catch (error) {
        if (options.signal?.aborted) throw error;
        const message = error instanceof FillPlanChanged ? error.message : new FillPlanChanged(error instanceof Error ? error.message : String(error)).message;
        return { started: false, planChanged: true, message, fill: this.fill };
      }
    }
    // A direct fill uses the press's preferences. A confirmed fill uses the resolved preferences from its snapshot.
    const preferences: AgentPreferences = { ...(options.model === undefined ? {} : { model: options.model }), ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }) };
    if (this.running !== undefined) {
      const busy = this.fill.state === 'running' || this.writer.state === 'running' || this.writer.state === 'waiting';
      if (busy && !await this.queuedFillHasSettled() && this.running !== undefined) {
        return { started: false, message: 'a fill of this product is already running', fill: this.fill };
      }
      // Wait for cleanup before starting another fill, including when the API has yet to see a settled job.
      await Promise.race([this.running, new Promise<void>((resolve) => setTimeout(resolve, 10_000))]);
      if (this.running !== undefined) return { started: false, message: 'the previous fill of this product is still closing its store; press again in a moment', fill: this.fill };
    }
    const publication = manifestPublicationState(this.folder);
    if (publication?.status === 'failed') return { started: false, message: `The catalogue could not be published: ${publication.message}`, fill: this.fill };
    const location = this.product();
    if ('message' in location) return { started: false, message: location.message, fill: this.fill };
    let owner: DatabaseOwner;
    let manifest: KindsManifest;
    let manifestPoint: PublishedManifestPoint;
    let targets = options.targets;
    let updatedPreparation: { plan: FillPlanView; order: readonly string[] } | undefined;
    const pluginsOnly = options.pluginsOnly === true || targets?.pluginsOnly === true;
    try {
      owner = await this.open(true, true);
      const prepared = confirmed ?? await owner.transaction('snapshot', async tx => {
        const published = await readPublishedManifestWithRevision(tx);
        if (published === undefined) return undefined;
        const selection = options.targetRevision !== undefined && options.targetRevision !== published.revision
          ? await this.prepareSelectedFill(tx, published.manifest, options.selected, pluginsOnly, targets?.vertex, options.retries)
          : undefined;
        return {
          manifest: published.manifest,
          point: { revision: published.revision, at: await publishedManifestInstant(tx), recordedThrough: published.recordedThrough },
          selection,
        };
      });
      if (prepared === undefined) {
        return { started: false, message: join(location.folder, KINDS_FILE) + ':1: the graph holds no published catalogue', fill: this.fill };
      }
      manifest = prepared.manifest;
      manifestPoint = prepared.point;
      if ('selection' in prepared && prepared.selection !== undefined) {
        if (!prepared.selection.ok) {
          return { started: false, message: 'The catalogue was published again during preparation. ' + prepared.selection.message, fill: this.fill };
        }
        const { plan, targets: selection } = prepared.selection;
        updatedPreparation = { plan, order: selection.order };
        targets = { kinds: selection.order, requested: plan.requestedKinds, vertex: selection.vertex, pluginsOnly };
      }
    } catch (error) {
      return { started: false, message: error instanceof Error ? error.message : String(error), fill: this.fill };
    }
    const product = manifest.productIdentity ?? location;
    // An explicit hard cap belongs to this press. The product's soft pause is recorded separately for agent runs.
    const tokenCap = options.tokenCap;
    // The press's own bounds on what it asks for (madarch-huq3.2): the units the run plans and the attempts one generation
    // gets. A bound it cannot honour is refused here, before the run claims its slot.
    const maxUnits = options.maxUnits;
    const retries = options.retries;
    let pauseAfterTokens: number | null;
    const admission = confirmed?.admission;
    try {
      if (tokenCap !== undefined && (!Number.isInteger(tokenCap) || tokenCap < 1)) throw new Error(`${manifest.file}:1: token cap must be a positive integer`);
      if (maxUnits !== undefined && (!Number.isInteger(maxUnits) || maxUnits < 1)) throw new Error(`${manifest.file}:1: max units must be a positive integer`);
      if (retries !== undefined && (!Number.isInteger(retries) || retries < 0)) throw new Error(`${manifest.file}:1: retries must be a whole number, 0 or more`);
      const selectedAgent = admission !== undefined ? admission.executor.agent : pluginsOnly ? undefined : options.agent === undefined ? configuredPluginAgent(this.storeFolder(), this.env) : options.agent === null ? undefined : pluginAgentOptions(options.agent, this.env, join(this.storeFolder(), 'agent-runs'), preferences);
      pauseAfterTokens = selectedAgent == null ? null : this.pauseAfterTokens();
      const plan = planManifestFill(manifest, product.folder, targets?.kinds, true, targets?.requested, pluginsOnly);
      if (!pluginsOnly && selectedAgent == null && plan.agentNeeds.length > 0) {
        const marks = await owner.transaction('snapshot', tx => readApplicability(tx, writeContractOf(manifest), applicabilitySnapshotOf(manifest)));
        const view = fillPlanView(manifest, product.folder, targets?.kinds, targets?.requested, [], false, marks);
        if (view.needsAgent.length > 0) throw new Error(`${manifest.file}:1: ${agentNeedMessage(view.needsAgent)}`);
      }
      assertPluginTurnsEnabled(plan.order, manifest.fill?.firstFill ?? engineFirstFillStages(),
        manifest.fill?.stages ?? { ok: true, file: join(product.folder, MANIFEST_FILE), stages: {}, lines: {} });
    } catch (error) {
      return { started: false, message: error instanceof Error ? error.message : String(error), fill: this.fill };
    }
    const repositories = this.repositories(manifest.productIdentity);
    // A product's code comes only from the repositories its manifest links under `repos:` (ALX-1937): the product's own
    // checkout is pinned to read its manifests and reaches no plugin and no agent as source code. A product that links
    // none has no code to read, and its own folder is still the one repository the run stands on; a folder that is no
    // Git checkout has no revision to pin.
    if (repositories.length === 0 && headCommitOf(product.folder) === undefined) {
      return { started: false, message: 'the product declares no code repository and its own folder is no Git checkout: connect one with "madarch repo add <name> <url>", then start the fill', fill: this.fill };
    }
    const missing = repositories.filter((repo) => !repo.present);
    if (missing.length > 0) {
      return { started: false, message: `the repositories ${missing.map((repo) => repo.name).join(', ')} are not checked out under repos/: run "madarch bootstrap" first`, fill: this.fill };
    }
    if (this.closed) return { started: false, message: 'the wiki is shutting down', fill: this.fill };
    if (this.resetting) return { started: false, message: 'this product is being started over: press again when it is done', fill: this.fill };
    // The older press consented to one agent: a choice saved meanwhile from another tab is not the one this press was for.
    if (admission === undefined && options.expectAgent !== undefined) {
      const saved = this.chosenAgent()?.id ?? null;
      if (saved !== options.expectAgent) {
        return { started: false, message: `the agent saved for this product is ${saved === null ? 'none' : saved}, not ${options.expectAgent === null ? 'none' : options.expectAgent} which this press was made for: read the choice again and press once more`, fill: this.fill };
      }
    }
    // A paused run keeps the language of the pages it already published (madarch-m38l.17).
    const current = manifest.language ?? 'en';
    const paused = this.pausedRun;
    const resuming = admission === undefined && paused !== undefined && options.task === undefined && (options.language === undefined || options.language === paused.language);
    const wanted = admission?.settings.language ?? (resuming ? paused.language : options.language ?? current);
    if (!Object.keys(CONTENT_LANGUAGES).includes(wanted)) {
      return { started: false, message: `"language" is ${JSON.stringify(wanted)}: the pages are written in ${Object.keys(CONTENT_LANGUAGES).join(' or ')}`, fill: this.fill };
    }
    // A language chosen for this press is a run setting. The product setting changes through catalogue publication.
    const startedAt = (this.options.now?.() ?? new Date()).toISOString();
    // The run's id names its trace, which the answer's progress is read from: it is the press's own moment, as every
    // reader of a run's trace finds it.
    const runId = `fill-${startedAt.replace(/[-:.]/gu, '').replace(/Z$/u, 'Z')}` + (admission === undefined ? '' : `-${crypto.randomUUID()}`);
    const selection = targets === undefined ? undefined : {
      selected: [...(options.selected ?? targets.kinds)], order: [...targets.kinds],
      ...(targets.vertex === undefined ? {} : { vertex: targets.vertex }),
      groups: targets.kinds.flatMap((kind) => {
        const declaration = manifest.kinds.get(kind);
        const plugins = confirmed === undefined ? pluginsFillingKind(manifest, kind)
          : confirmed.view.units.filter(unit => unit.kind === kind).map(unit => unit.plugin);
        return plugins.map((plugin) => ({ kind, group: declaration?.group ?? null, plugin, stageUnitId: pluginTurnUnitId(plugin, kind, targets?.vertex) }));
      }),
    };
    const runRecord = { runId, product: product.name, at: Date.parse(startedAt), selection, admission };
    let queued: Extract<EnqueueResult, { created: true }> | undefined;
    if (admission !== undefined && this.options.fillQueued === true) {
      options.signal?.throwIfAborted();
      const owner = await this.open();
      const database = await this.fillDatabase(owner);
      const queue = this.fillQueue ??= await openFillRunQueue(owner);
      await queue.recover(FILL_RUN_QUEUE);
      const result = await writeOrchestration(database, async tx => {
        const result = await enqueueFillRun(queue, { product: product.folder, store: this.storeFolder(), runId, confirmed: true }, tx);
        if (result.created) {
          await createRunIn(tx, runRecord);
          if (pauseAfterTokens !== null) await recordRunPauseSettingIn(tx, { runId, afterTokens: pauseAfterTokens });
        }
        return result;
      });
      if (!result.created) return { started: false, message: 'a fill of this product is already running', fill: this.fill };
      queued = result;
    }
    this.stopAsked = false;
    // A resumed run takes the pause off the store: what stands there now is the run that starts, not the one it ended.
    this.clearPause();
    const asked = resuming ? paused : undefined;
    // A run limited to a task keeps the task it was pressed for; a resumed task carries the one it paused on.
    const task = asked?.task ?? options.task;
    // A run under way is marked before it starts: a server that restarts during it must not restore the list of the run
    // before. The old list is removed as the same act, so a failed or interrupted run leaves it unknown, not stale.
    let folder: string;
    try {
      folder = this.storeFolder();
    } catch (error) {
      return { started: false, message: `the run could not find the store it belongs to, so it did not start: ${error instanceof Error ? error.message : String(error)}`, fill: this.fill };
    }
    try {
      withSpanSync('fs.mkdir', { 'file.path': folder }, () => mkdirSync(folder, { recursive: true }));
      withSpanSync('fs.write', { 'file.path': this.activeFillFile(), 'file.bytes': Buffer.byteLength(`${JSON.stringify({ startedAt })}\n`) }, () => writeFileSync(this.activeFillFile(), `${JSON.stringify({ startedAt })}\n`, 'utf8'));
      withSpanSync('fs.remove', { 'file.path': join(folder, CHANGED_PAGES_FILE) }, () => rmSync(join(folder, CHANGED_PAGES_FILE), { force: true }));
    } catch (error) {
      try { withSpanSync('fs.remove', { 'file.path': this.activeFillFile() }, () => rmSync(this.activeFillFile(), { force: true })); } catch { /* the launched run has not begun; its mark is only a file */ }
      const message = `the run of ${folder} could not be marked as active: ${error instanceof Error ? error.message : String(error)}`;
      if (queued === undefined) return { started: false, message, fill: this.fill };
      this.options.errorLog?.(message);
    }
    this.changedPages = undefined;
    this.changedLoaded = true;
    const chosen = admission === undefined ? this.chosenAgent() : null;
    const seeded = resuming && this.writer.units.length > 0 ? this.writer : undefined;
    const agent = seeded?.agent ?? chosen;
    // A writer waits for the agent stage's units, and only a stage with tools writes a page: a fill
    // whose steps hold none of them starts no writer, so a person is not told "the agent is writing"
    // for a run that could never write (madarch-8bdc.2.5; the chosen agent is kept for that step).
    const writes = agent !== null && fillWritesPages();
    this.writer = seeded === undefined
      ? { state: writes ? 'waiting' : 'idle', agent, units: [] }
      : { ...seeded, state: writes ? 'waiting' : 'idle', current: undefined };
    this.pausedRun = undefined;
    // The store opens before the press answers (madarch-8bdc.2.5): a page asked while the fill starts is answered from a
    // store that stands, never pays its own open on a page's thread (measured: the first answers after a press waited
    // 1.9 s for it on two cores, one of them busy).
    if (publication?.status !== 'pending') await this.open().catch(() => undefined);
    const request = { ...(options.agent === undefined ? {} : { agent: options.agent }), ...(options.model === undefined ? {} : { model: options.model }), ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }), ...(tokenCap === undefined ? {} : { tokenCap }), ...(maxUnits === undefined ? {} : { maxUnits }), ...(retries === undefined ? {} : { retries }), ...(wanted === undefined ? {} : { language: wanted }), ...(task === undefined ? {} : { task }), ...(targets === undefined ? {} : { targets: { ...targets, ...(pluginsOnly ? { pluginsOnly: true } : {}) } }) };
    if (queued === undefined && publication?.status !== 'pending') {
      const database = await this.fillDatabase(await this.open());
      await createRun(database, runRecord);
      if (pauseAfterTokens !== null) await recordRunPauseSetting(database, { runId, afterTokens: pauseAfterTokens });
    }
    const press = { ...request, manifestPoint, selection, admission };
    // The repository the run reads, as the product declares it: the card says what it is reading
    // before the run's own trace has a unit to count.
    this.fillRunId = runId;
    this.fill = { state: 'running', runPhase: 'running', startedAt, runId, commit: 0, commits: 0, gaps: 0, ...(updatedPreparation === undefined ? {} : { message: 'The catalogue was published again during preparation. This fill uses the updated plan.' }), ...(repositories[0] === undefined ? {} : { repository: repositories[0].name }), limits: { maxUnits: maxUnits ?? null, retries: retries ?? DEFAULT_ORCHESTRATOR_LIMITS.retries } };
    this.notifyRun();
    this.running = (async () => {
      try {
        const ready = await waitForManifestPublication(this.folder, this.publicationWait.signal);
        if (this.closed) return;
        if (ready?.status === 'failed') throw new Error(`The catalogue could not be published: ${ready.message}`);
        await (this.options.fillQueued === true ? this.runQueuedFill(product, runId, press, pauseAfterTokens, queued) : this.runInlineFill(product, runId, press, pauseAfterTokens));
      } catch (error) {
        if (publication?.status !== 'pending') await failRequestedFill(await this.fillDatabase(await this.open()), runId, error instanceof Error ? error.message : String(error));
        if (this.closed) return;
        this.fill = { state: 'failed', runPhase: 'failed', startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), message: error instanceof Error ? error.message : String(error), code: 'store' };
        if (this.writer.state === 'waiting') this.writer = { ...this.writer, state: 'idle' };
        this.notifyRun();
      }
    })().finally(() => {
      // The mark goes only when the run is over, after its result is recorded: a restart before this point has no list.
      this.clearActiveFill();
      this.running = undefined;
      this.fillRun = undefined;
    });
    return { started: true, runId, fill: this.fill, ...(confirmed === undefined ? {} : { plan: confirmed.view }), ...(updatedPreparation === undefined ? {} : { updatedPreparation }) };
  }

  /**
   * Writes the run a press's worker could not write before its catalogue finished publishing (ALX-3695): the run's row
   * stands with the pause threshold the press was made with, before the run is queued. Without this write the pause gate
   * reads a record no threshold was ever kept on, and a run pressed while the catalogue published never takes the pause
   * it was pressed with. A run already standing was written by the press itself, threshold and all.
   */
  private async pressRun(owner: DatabaseOwner, product: ProductLocation, runId: string, asked: { readonly selection?: import('../fill/fsm.js').RunSelection; readonly admission?: FillAdmission }, pauseAfterTokens: number | null): Promise<void> {
    if (await readRun(owner, runId) !== null) return;
    const database = await this.fillDatabase(owner);
    await createRun(database, { runId, product: product.name, at: Date.parse(this.fill.startedAt!), selection: asked.selection, admission: asked.admission });
    if (pauseAfterTokens !== null) await recordRunPauseSetting(database, { runId, afterTokens: pauseAfterTokens });
  }

  /**
   * Fills the store in this process (madarch-8bdc.9): what `madarch fill`, a test that drives this class alone and every
   * caller that is not the api role does. The server's products ask a fill process instead (`runQueuedFill`).
   */
  private async runInlineFill(product: ProductLocation, runId: string, asked: { readonly admission?: FillAdmission; readonly manifestPoint: PublishedManifestPoint; readonly agent?: string | null; readonly model?: string; readonly reasoning?: string; readonly tokenCap?: number; readonly maxUnits?: number; readonly retries?: number; readonly language?: string; readonly task?: string; readonly selection?: import('../fill/fsm.js').RunSelection; readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean } }, pauseAfterTokens: number | null = null): Promise<void> {
    const storeFolder = this.storeFolder();
    this.fillRunId = runId;
    let result: KnowledgeFillResult | undefined;
    try {
      const owner = await createDatabaseOwner({ store: storeDatabasePath(storeFolder), connectOnly: true });
      await this.pressRun(owner, product, runId, asked, pauseAfterTokens);
      const run = await startKnowledgeFill({
        productFolder: product.folder,
        storeFolder,
        runId,
        database: owner,
        manifestPoint: asked.manifestPoint,
        env: this.env,
        ...(asked.admission === undefined ? {} : { admission: asked.admission }),
        ...(asked.admission !== undefined || asked.agent === undefined ? {} : { pluginAgent: asked.agent === null ? null : pluginAgentOptions(asked.agent, this.env, join(storeFolder, 'agent-runs'), { ...(asked.model === undefined ? {} : { model: asked.model }), ...(asked.reasoning === undefined ? {} : { reasoning: asked.reasoning }) }) }),
        ...(asked.tokenCap === undefined ? {} : { tokenCap: asked.tokenCap }),
        ...(asked.maxUnits === undefined ? {} : { maxUnits: asked.maxUnits }),
        ...(asked.retries === undefined ? {} : { retries: asked.retries }),
        prepareContract: async (contract, plugins) => await requestStorePreparation(storeDatabasePath(storeFolder), contract, plugins),
        ...(asked.targets === undefined ? {} : { targets: asked.targets }),
        onPublish: () => { void this.published(undefined).catch(() => undefined); },
      });
      this.fillRun = run;
      try {
        result = await run.done;
      } finally {
        this.fillRun = undefined;
        await run.close().catch(() => undefined);
      }
    } catch (error) {
      await failRequestedFill(await this.fillDatabase(await this.open()), runId, error instanceof Error ? error.message : String(error));
      this.fill = { state: 'failed', startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), message: error instanceof Error ? error.message : String(error), code: 'store' };
      this.notifyRun();
      return;
    }
    if (result === undefined || !result.ok) {
      this.fill = {
        state: result?.state === 'paused' ? 'paused' : result?.state === 'cancelled' ? 'stopped' : 'failed', runPhase: result?.state === 'paused' ? 'paused' : result?.state === 'cancelled' ? 'stopped' : result?.state === 'completed_partial' ? 'partial' : 'failed', runId, startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(),
        ...(result?.message === undefined ? {} : { message: result.message }), code: 'fill',
      };
      this.notifyRun();
      return;
    }
    await this.published(undefined).catch(() => undefined);
    this.changedLoaded = false;
    if (this.writer.state === 'waiting' && this.writer.units.length === 0) this.writer = { ...this.writer, state: 'idle' };
    this.fill = {
      state: 'done', runPhase: 'succeeded', startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), gaps: 0,
      changed: this.lastChangedPages() ?? [],
      ...(result.unread === undefined || result.unread.length === 0 ? {} : { unread: [...result.unread] }),
    };
    this.notifyRun();
    // A standalone fill owns the fill only. The serving host validates after queued fills; an inline caller asks
    // graphVerdicts explicitly when it needs validation, rather than inheriting unrelated work at close.
    this.lastUse = Date.now();
  }

  /**
   * Asks for the fill through the store's own queue and follows it where its own state is written (madarch-8bdc.9): the
   * api role never fills in the process that answers pages — a fill process of the same binary claims the job, reads git
   * and publishes into the store, and the pages read what it published. The two talk only through PostgreSQL.
   */
  private async runQueuedFill(product: ProductLocation, runId: string, asked: { readonly manifestPoint: PublishedManifestPoint; readonly agent?: string | null; readonly model?: string; readonly reasoning?: string; readonly tokenCap?: number; readonly maxUnits?: number; readonly retries?: number; readonly language?: string; readonly task?: string; readonly selection?: import('../fill/fsm.js').RunSelection; readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean } }, pauseAfterTokens: number | null = null, queued?: Extract<EnqueueResult, { created: true }>): Promise<void> {
    const storeFolder = this.storeFolder();
    this.fillRunId = runId;
    let state: string | undefined;
    let end: Awaited<ReturnType<typeof readFillEnd>> = null;
    try {
      const owner: DatabaseOwner = await this.open();
      if (queued === undefined) await this.pressRun(owner, product, runId, asked, pauseAfterTokens);
      // One queue per product, opened with its store and closed with it: starting and stopping the queue's own scheduler
      // around every press cost more than the fill it asked for.
      this.fillQueue ??= await openFillRunQueue(owner);
      const job = { product: product.folder, store: storeFolder, runId, manifestPoint: asked.manifestPoint, ...(asked.agent === undefined ? {} : { agent: asked.agent }), ...(asked.model === undefined ? {} : { model: asked.model }), ...(asked.reasoning === undefined ? {} : { reasoning: asked.reasoning }), ...(asked.tokenCap === undefined ? {} : { tokenCap: asked.tokenCap }), ...(asked.maxUnits === undefined ? {} : { maxUnits: asked.maxUnits }), ...(asked.retries === undefined ? {} : { retries: asked.retries }), ...(asked.language === undefined ? {} : { language: asked.language }), ...(asked.task === undefined ? {} : { task: asked.task }), ...(asked.targets === undefined ? {} : { targets: asked.targets }) };
      let asked0 = queued ?? await enqueueFillRun(this.fillQueue, job);
      if (!asked0.created) {
        // A job the queue still holds is one whose attempt ended without settling — a process that died — and the sweep
        // hands it to the next attempt; the press waits behind that attempt rather than being refused (ALX-2024).
        await this.fillQueue.recover(FILL_RUN_QUEUE).catch(() => undefined);
        asked0 = await enqueueFillRun(this.fillQueue, job);
      }
      if (!asked0.created) {
        // The product's fill is queued or running and this press adds nothing to it: its own request ends here, so the
        // page that pressed it answers instead of waiting for an end nobody will write (ALX-2024).
        const message = 'a fill of this product is already running';
        await failRequestedFill(await this.fillDatabase(owner), runId, message);
        this.fill = { state: 'failed', startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), message, code: 'fill' };
        this.notifyRun();
        return;
      }
      const cleanup: RunCleanupContext = { database: await this.fillDatabase(owner), product: product.name, clock: Date.now };
      // The run's end is the row the process that ran it writes once the store is finished (madarch-8bdc.9): its
      // terminal run row alone is not the store's publication, because the pins a page reads land after it. What the run
      // answered — the reason it did not finish, the repositories it could not read — is written there too.
      let polls = 0;
      for (;;) {
        if (this.closed) return;
        end = await readFillEnd(owner, runId).catch(() => null);
        if (end !== null) {
          state = end.state;
          break;
        }
        // Every fifth second the queue is asked whether the job it was given still has an attempt left: a job whose
        // retries are spent leaves the run standing for no one, and the press ends it rather than waiting for ever
        // (ALX-2024).
        if (++polls % 20 === 0) {
          await this.fillQueue.recover(FILL_RUN_QUEUE).catch(() => undefined);
          const held = await this.fillQueue.job(FILL_RUN_QUEUE, asked0.id).catch(() => null);
          if (held !== null && (held.state === 'failed' || held.state === 'cancelled')) {
            end = await readFillEnd(owner, runId).catch(() => null);
            if (end !== null) {
              state = end.state;
              break;
            }
            const interrupted = await readRun(owner, runId);
            if (interrupted?.state === 'cancelling' || interrupted?.state === 'cancelled') {
              await this.cancelStoredRun(owner, cleanup.database, product.name, runId, 'the person stopped the run');
              continue;
            }
            const message = 'the process that ran it ended';
            // The run's own answer is its end: one whose transition another caller won — its own completion committing
            // `succeeded` while it still finishes the store — keeps what it committed, so this press writes nothing and
            // keeps waiting for that end. Only the caller that moved the run publishes the fallback failure
            // (ALX-2024, ALX-2026 finding 4).
            const moved = await failRequestedFill(cleanup.database, runId, message)
              || (await failAndSettleRun(cleanup, { runId, detail: message })).transitioned;
            if (!moved) {
              await Bun.sleep(250);
              continue;
            }
            await writeFillEndIfAbsent(cleanup.database, { runId, state: 'failed', message });
            end = await readFillEnd(owner, runId).catch(() => null);
            state = end?.state ?? 'failed';
            break;
          }
        }
        await Bun.sleep(250);
      }
    } catch (error) {
      await failRequestedFill(await this.fillDatabase(await this.open()), runId, error instanceof Error ? error.message : String(error));
      this.fill = { state: 'failed', startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), message: error instanceof Error ? error.message : String(error), code: 'store' };
      this.notifyRun();
      return;
    }
    if (state !== 'succeeded') {
      this.fill = { state: state === 'paused' ? 'paused' : state === 'cancelled' ? 'stopped' : 'failed', runPhase: state === 'paused' ? 'paused' : state === 'cancelled' ? 'stopped' : state === 'completed_partial' ? 'partial' : 'failed', runId, startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), message: end?.message ?? `the fill ended ${state ?? 'without a run'}`, code: 'fill' };
      this.notifyRun();
      return;
    }
    // The run's end read its pins into the store: the answers after it state what it published.
    await this.published(undefined).catch((error: unknown) => {
      this.options.errorLog?.(`the knowledge wiki could not read the store ${storeFolder} after the run: ${error instanceof Error ? error.message : String(error)}`);
    });
    // A run that ended says which pages it changed: this fill writes no page, so the answer is the empty list unless the
    // store kept a record of pages the run changed — never an absent field a reader would take for "unknown".
    this.changedLoaded = false;
    if (this.writer.state === 'waiting' && this.writer.units.length === 0) this.writer = { ...this.writer, state: 'idle' };
    // The repositories the run could not read are the checkouts with no commit: the answer names them from the files,
    // where the process that pressed the fill and the one that ran it agree without a second record.
    const unread: { repository: string; path: string; reason: string }[] = end?.unread === undefined ? await this.unreadOf() : [...end.unread];
    this.fill = {
      state: 'done', runPhase: 'succeeded', startedAt: this.fill.startedAt, finishedAt: (this.options.now?.() ?? new Date()).toISOString(), gaps: 0,
      changed: this.lastChangedPages() ?? [],
      ...(unread.length === 0 ? {} : { unread }),
    };
    this.notifyRun();
    this.lastUse = Date.now();
    // The rules and the judge read the store as soon as the fill ends (madarch-mwhd.1 finding 6): a reader who opens the
    // settings page afterwards sees what was decided, not a page that has to start the work itself.
    void this.graphVerdicts({ force: true }).catch((error: unknown) => {
      this.options.errorLog?.(`the knowledge wiki could not validate the graph after the fill: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  // ---- what a run changed -------------------------------------------------------------------

  /** The file marking a run between its start and the end of its run job. */
  private activeFillFile(): string {
    return join(this.storeFolder(), ACTIVE_FILL_FILE);
  }


  /**
   * A run that was under way when the server stopped cannot be restored: its result was never written, and the list
   * beside the store belongs to the run before. The mark is what tells the two apart; this removes both the stale list
   * and the mark, at the launch of the product.
   */
  private invalidateInterruptedRun(): void {
    let folder: string;
    try {
      const product = this.product();
      if ('message' in product) return;
      folder = this.storeFolder();
    } catch {
      return; // a product that cannot be read has no store and no list to restore
    }
    try {
      if (!invalidateInterruptedRun(folder)) return;
      this.changedPages = undefined;
      this.changedLoaded = true;
    } catch (error) {
      this.options.errorLog?.(`the knowledge wiki could not invalidate the changed pages of the interrupted fill of ${folder}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Single-flight wrapper so concurrent opens share one startup recovery pass until confirmed settled. */
  private async ensureStartupRecovery(owner: DatabaseOwner): Promise<void> {
    if (this.startupRecovered) return;
    if (this.startupRecovery === undefined) {
      this.startupRecovery = this.recoverInterruptedRun(owner)
        .then((settled) => { if (settled) this.startupRecovered = true; })
        .finally(() => { this.startupRecovery = undefined; });
    }
    await this.startupRecovery;
  }

  /**
   * Transitions an unfinished run left in the store before this server started to a terminal state and releases the
   * product's chain slot, unless a live queue worker still holds it (ALX-3949). Paused runs and runs started after
   * this server launched (such as a concurrent daemon update watch run) are preserved.
   *
   * Returns `true` once no unrecovered pre-startup live run remains; `false` when a transient error or a still-valid
   * lease deferred recovery so a subsequent request can retry after the lease expires.
   */
  private async recoverInterruptedRun(owner: DatabaseOwner): Promise<boolean> {
    if (this.fillRun !== undefined || this.running !== undefined) return false;
    const product = this.product();
    if ('message' in product) return true;
    try {
      const database = await this.fillDatabase(owner);
      let run = await readLiveRun(database, product.name);
      if (run === null) {
        // Cancellation can commit the terminal run before settling its chain. The live-run read hides that record,
        // but the chain still names it.
        const runId = await readActiveRunId(database, product.name);
        if (runId === null) return true;
        run = await readRun(database, runId);
        if (run?.state !== 'cancelled') return run === null || run.state === 'paused' || isFinalRunState(run.state);
      }
      if (run.state === 'paused') return true;
      if (this.options.directFillRunId?.(product.folder) === run.runId) return false;
      const runId = run.runId;
      const alreadyCancelled = run.state === 'cancelled';
      const retryingCancellation = alreadyCancelled || (run.state === 'cancelling' && this.recoveryCancellations?.has(runId) === true);
      // A run created or updated at/after this server launched may be a live direct update run (`daemonFills.run`).
      if (!alreadyCancelled && (run.createdAt >= this.startedAt || (!retryingCancellation && run.updatedAt >= this.startedAt))) return true;
      const ownership = await openRunOwnership(owner, product.folder);
      if (ownership === null) return false;
      try {
        if (run.state === 'cancelling' || alreadyCancelled) {
          if (!retryingCancellation && (await readRunUnits(database, runId)).some((unit) => unit.updatedAt >= this.startedAt)) return true;
          const eligible = async (tx: OuterTransaction): Promise<boolean> => {
            if (this.fillRun !== undefined || this.running !== undefined || this.options.directFillRunId?.(product.folder) === runId) return false;
            const units = await readRunUnitsIn(tx, runId);
            const unclaimed = (await ownership.stateIn(tx, runId, units.filter(unit => !isFinalUnitState(unit.state)).map(unit => unit.unitId))) !== 'unfinished';
            if (unclaimed && !alreadyCancelled) this.recoveryCancellations?.add(runId);
            return unclaimed;
          };
          const end = { runId, state: 'cancelled' as const, message: 'the run was stopped' };
          // Keep the chain pointing at the terminal run until its end is saved, including if recovery itself is cut.
          if (alreadyCancelled && !(await writeCancelledEndIfUnfinished(database, end, eligible))) {
            const saved = await readFillEnd(database, runId);
            if (saved === null || saved.state === 'paused') return false;
          }
          const outcome = await cancelRun(this.controlContext(owner, database, product.name), {
            runId, cause: 'the process that ran it ended', eligible,
          });
          if (!outcome.lapsed && outcome.run.state === 'cancelled') {
            if (!alreadyCancelled) await writeCancelledEndIfUnfinished(database, end);
            return true;
          }
          return isFinalRunState(outcome.run.state) && !outcome.lapsed;
        }
        const eligible = async (tx: OuterTransaction): Promise<boolean> => {
          if (this.fillRun !== undefined || this.running !== undefined || this.options.directFillRunId?.(product.folder) === runId) return false;
          const current = await readRunIn(tx, runId);
          if (current === null || isFinalRunState(current.state) || current.state === 'paused') return false;
          if (current.createdAt >= this.startedAt || current.updatedAt >= this.startedAt) return false;
          const units = await readRunUnitsIn(tx, runId);
          if (units.some((unit) => unit.updatedAt >= this.startedAt)) return false;
          const unitIds = units.filter((unit) => !isFinalUnitState(unit.state)).map((unit) => unit.unitId);
          return (await ownership.stateIn(tx, runId, unitIds)) !== 'unfinished';
        };
        const failed = await failAndSettleRun({ database, product: product.name, clock: Date.now }, {
          runId, detail: 'the process that ran it ended', eligible,
        });
        return !failed.lapsed;
      } finally {
        await ownership.close();
      }
    } catch (error) {
      this.options.errorLog?.(`the knowledge wiki could not recover an interrupted fill of ${product.name}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** The mark is removed once the run is over, whether it completed or failed. */
  private clearActiveFill(): void {
    try {
      withSpanSync('fs.remove', { 'file.path': this.activeFillFile() }, () => rmSync(this.activeFillFile(), { force: true }));
    } catch (error) {
      this.options.errorLog?.(`the knowledge wiki could not clear the mark of the fill of ${this.storeFolder()}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }




  /** The pages the last fill changed, as kept beside the store; absent when none was recorded or it is not that run's. */
  private lastChangedPages(): ChangedPage[] | undefined {
    if (this.changedLoaded) return this.changedPages;
    this.changedLoaded = true;
    this.changedPages = readChangedPages(this.storeFolder(), this.lastFill());
    return this.changedPages;
  }

  // ---- the agent stage ---------------------------------------------------------------------

  /**
   * What the agent did to write one page: the records of the newest run that wrote it, or of the run asked for. A page no
   * run of this machine wrote has an empty journal, which the reader is told in words, rather than a refusal: the journal
   * is the store's, and which pages it holds is answered by its own files (madarch-m38l.23).
   */
  journalOf(pageId: string, run?: string): PageJournal {
    const unit = this.journalUnitOf(pageId);
    if (unit === undefined) return { run: null, runs: [], records: [], totals: NO_COUNTERS, problems: [] };
    return journalOfUnit(journalFolder(this.storeFolder()), unit, run);
  }

  /** The unit whose journal holds the page: the page's own id, or the localized source of a document's page. */
  private journalUnitOf(pageId: string): string | undefined {
    const index = this.journalIndex();
    return [pageId, `${LOCALIZED_SOURCE_UNIT}${pageId}`].find((candidate) => index.has(candidate));
  }

  /** What each unit of the journal wrote, by the runs that hold it; each run file is read again only when it has changed. */
  private readonly journalFiles = new Map<string, { stamp: string; units: Map<string, string[]> }>();

  private journalIndex(): Map<string, string[]> {
    // A product whose folder names no store (no manifest beside it, as a reader built for one page may be) holds no
    // journal: the page is read all the same and says nothing of a journal, rather than refusing to be read.
    let folder: string;
    try { folder = journalFolder(this.storeFolder()); } catch { return new Map(); }
    let names: string[] = [];
    try { names = withSpanSync('fs.readdir', { 'file.path': folder }, (span) => { const result = readdirSync(folder); span.setAttribute('file.entries', result.length); return result; }).filter((name) => name.startsWith('run-') && name.endsWith('.jsonl')).sort(byCodePoint); }
    catch { names = []; }
    const index = new Map<string, string[]>();
    withSpanSync('journal.index', { 'file.path': folder, 'journal.entries': names.length }, () => {
      for (const name of names) {
        const file = join(folder, name);
        const run = name.slice(0, -'.jsonl'.length);
        let stamp: string;
        try { const stat = statSync(file); stamp = `${stat.size}:${stat.mtimeMs}`; }
        catch { continue; }
        let entry = this.journalFiles.get(file);
        if (entry === undefined || entry.stamp !== stamp) {
          const units = new Map<string, string[]>();
          for (const record of readJournalFile(file).records) units.set(record.unit, [run]);
          entry = { stamp, units };
          this.journalFiles.set(file, entry);
        }
        for (const unit of entry.units.keys()) {
          const runs = index.get(unit);
          if (runs === undefined) index.set(unit, [run]);
          else runs.push(run);
        }
      }
      for (const runs of index.values()) runs.sort(byCodePoint);
    });
    return index;
  }

  private get env(): DraftEnv {
    return this.options.env ?? process.env;
  }

  private choiceFile(): string {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    return join(this.options.storeRoot, product.id, 'writer.json');
  }

  /** The product's writer settings as stored, before they are read into roles and bounds (madarch-ztyq.9). */
  private settingsRecord(): Record<string, unknown> {
    return readAgentSettings(this.choiceFile());
  }

  /**
   * The optional soft pause of a fill (owner's decision, 2026-11-30): a person may ask the run to pause once it has
   * observed this many tokens, and no other cap exists — a run without the setting works until it has an answer. The
   * setting is off by default; a value stored as `tokenCap` by an older build is not read here, because that number
   * was a hard cap and reading it as a pause would keep a limit the owner removed.
   */
  private pauseAfterTokens(): number | null {
    const file = this.choiceFile();
    const value = this.settingsRecord()['pauseAfterTokens'];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new Error(`${file}:1: pauseAfterTokens is the spend after which a fill pauses, a positive whole number, or null for no pause; got ${JSON.stringify(value)}`);
    }
    return value;
  }

  /** Saves the optional pause: the spend after which a fill pauses, or null to switch the pause off. */
  async setPauseAfterTokens(value: number | null): Promise<{ ok: true; value: number | null } | { ok: false; status: number; message: string }> {
    const file = this.choiceFile();
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) {
      return { ok: false, status: 400, message: `${file}:1: pauseAfterTokens is the spend after which a fill pauses, a positive whole number, or null for no pause; got ${JSON.stringify(value)}` };
    }
    await this.updateSettings((body) => {
      if (value === null) delete body['pauseAfterTokens'];
      else body['pauseAfterTokens'] = value;
    }, { notify: true });
    return { ok: true, value };
  }

  /**
   * The token limit and the retries a preparation form starts from (ALX-3946): the product remembers what a person last
   * pressed with, and the next preparation shows it. They are the form's defaults alone — the engine reads neither from
   * here, because a run carries the bounds its press names. The keys are `runTokenCap` and `runRetries`, not `tokenCap`:
   * an older release stored a hard cap as `tokenCap` and the owner removed it, so that value must not return as a default.
   */
  private runTokenCap(): number | null {
    const file = this.choiceFile();
    const value = this.settingsRecord()['runTokenCap'];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new Error(`${file}:1: runTokenCap is the token limit a preparation starts from, a positive whole number, or null for no limit; got ${JSON.stringify(value)}`);
    }
    return value;
  }

  /** The retries per unit a preparation form starts from; null leaves the engine's own number. */
  private runRetries(): number | null {
    const file = this.choiceFile();
    const value = this.settingsRecord()['runRetries'];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`${file}:1: runRetries is the retries per unit a preparation starts from, a whole number of 0 or more, or null for the engine's own; got ${JSON.stringify(value)}`);
    }
    return value;
  }

  /** Saves the token limit a preparation form starts from, or null for no limit. */
  async setRunTokenCap(value: number | null): Promise<{ ok: true; value: number | null } | { ok: false; status: number; message: string }> {
    const file = this.choiceFile();
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) {
      return { ok: false, status: 400, message: `${file}:1: runTokenCap is the token limit a preparation starts from, a positive whole number, or null for no limit; got ${JSON.stringify(value)}` };
    }
    await this.updateSettings((body) => {
      if (value === null) delete body['runTokenCap'];
      else body['runTokenCap'] = value;
    }, { notify: true });
    return { ok: true, value };
  }

  /** Saves the retries per unit a preparation form starts from, or null for the engine's own number. */
  async setRunRetries(value: number | null): Promise<{ ok: true; value: number | null } | { ok: false; status: number; message: string }> {
    const file = this.choiceFile();
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      return { ok: false, status: 400, message: `${file}:1: runRetries is the retries per unit a preparation starts from, a whole number of 0 or more, or null for the engine's own; got ${JSON.stringify(value)}` };
    }
    await this.updateSettings((body) => {
      if (value === null) delete body['runRetries'];
      else body['runRetries'] = value;
    }, { notify: true });
    return { ok: true, value };
  }

  /** The most revision requests one page may receive in a pass: the stored setting, or the default when none is set. */
  private editorialRequestsPerPage(): number {
    const file = this.choiceFile();
    const value = this.settingsRecord()['editorialRequestsPerPage'];
    if (value === undefined) return DEFAULT_EDITORIAL_REQUESTS_PER_PAGE;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_EDITORIAL_REQUESTS) {
      throw new Error(`${file}:1: editorialRequestsPerPage is the most revision requests one page may receive, an integer from 0 to ${MAX_EDITORIAL_REQUESTS}; got ${JSON.stringify(value)}`);
    }
    return value;
  }

  /**
   * Saves the per-page editorial bound (madarch-ztyq.9, review 199). It is the product's setting, so it lives
   * beside the roles and survives a role being removed; the next fill carries it to the writer.
   */
  async setEditorialRequestsPerPage(value: number): Promise<{ ok: true; value: number } | { ok: false; status: number; message: string }> {
    const file = this.choiceFile();
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_EDITORIAL_REQUESTS) {
      return { ok: false, status: 400, message: `${file}:1: editorialRequestsPerPage is the most revision requests one page may receive, an integer from 0 to ${MAX_EDITORIAL_REQUESTS}; got ${JSON.stringify(value)}` };
    }
    await this.updateSettings((body) => { body.editorialRequestsPerPage = value; }, { notify: true });
    return { ok: true, value };
  }

  /**
   * The one owner of the product's settings file: it reads the record, applies `change` to it and commits it inside one
   * critical section, so a save of one field never writes the record another save has already moved on from. Every
   * writer of `writer.json` — the writer's bounds and the roles — goes through here, and nothing writes it otherwise.
   */
  private async updateSettings<T>(change: (body: Record<string, unknown>) => T, options: { removeWhenEmpty?: boolean; notify?: boolean } = {}): Promise<T> {
    const file = this.choiceFile();
    return await withSettingsWrite(file, async () => {
      const body = this.settingsRecord();
      const answer = change(body);
      await this.commitSettings(file, body, options.removeWhenEmpty === true && Object.keys(body).length === 0);
      if (options.notify) this.notify();
      return answer;
    });
  }

  /** Writes the product's settings file whole, the way every setting is stored: one file, one atomic rename. */
  private async commitSettings(file: string, body: Record<string, unknown>, remove: boolean): Promise<void> {
    if (remove) {
      await withSpan('fs.remove', { 'file.path': file }, async () => await rm(file, { force: true }));
      return;
    }
    await withSpan('fs.mkdir', { 'file.path': dirname(file) }, async () => await mkdir(dirname(file), { recursive: true }));
    const temporary = `${file}.${process.pid}.${(this.choiceWrites += 1)}.tmp`;
    await withSpan('fs.write', { 'file.path': temporary, 'file.bytes': Buffer.byteLength(`${JSON.stringify(body)}\n`) }, async () => await writeFile(temporary, `${JSON.stringify(body)}\n`, 'utf8'));
    await withSpan('fs.rename', { 'file.from': temporary, 'file.to': file }, async () => await rename(temporary, file));
  }

  /**
   * What the choice file holds (madarch-j6ho.2): the writer's pair at the top level, as the earlier releases wrote it,
   * and the other roles under `roles`. A role that is absent is unassigned, never guessed.
   */
  private modelAssignments(): ModelAssignments {
    const file = this.choiceFile();
    const body = this.settingsRecord() as { agent?: unknown; model?: unknown; reasoning?: unknown; roles?: unknown };
    const pair = (value: unknown, where: string): ModelPair => {
      if (typeof value !== 'object' || value === null) throw new Error(`${file}:1: ${where} is not an object with an agent`);
      const held = value as { agent?: unknown; model?: unknown; reasoning?: unknown };
      if (typeof held.agent !== 'string') throw new Error(`${file}:1: ${where} has no agent id`);
      const entry = adapterOf(held.agent);
      if (entry === undefined) throw new Error(`${file}:1: ${where} names ${JSON.stringify(held.agent)}, which is not an agent madarch offers`);
      if (held.model !== undefined && typeof held.model !== 'string') throw new Error(`${file}:1: ${where}.model is not a string`);
      if (held.reasoning !== undefined && typeof held.reasoning !== 'string') throw new Error(`${file}:1: ${where}.reasoning is not a string`);
      return modelPair({ agent: entry.id, ...(typeof held.model === 'string' ? { model: held.model } : {}), ...(typeof held.reasoning === 'string' ? { reasoning: held.reasoning } : {}) });
    };
    if (body.agent !== undefined && typeof body.agent !== 'string') throw new Error(`${file}:1: the writer choice has no agent id`);
    const roles = body.roles;
    if (roles !== undefined && (typeof roles !== 'object' || roles === null || Array.isArray(roles))) throw new Error(`${file}:1: roles is not an object`);
    const heldRoles = (roles ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(heldRoles)) if (!isModelRole(key)) throw new Error(`${file}:1: roles.${key} is not a role madarch knows (${['writing', 'classification', 'analysis', 'editing'].join(', ')})`);
    const writing = typeof body.agent === 'string'
      ? pair(body, 'the writer choice')
      : heldRoles.writing === undefined
        ? null
        : pair(heldRoles.writing, 'roles.writing');
    const other = (role: 'classification' | 'analysis' | 'editing'): ModelPair | null => heldRoles[role] === undefined ? null : pair(heldRoles[role], `roles.${role}`);
    return { writing, classification: other('classification'), analysis: other('analysis'), editing: other('editing') };
  }

  /** The writer's pair, read as the writing role; compatibility for the callers that ask for one agent. */
  private choiceRecord(): ModelPair | null {
    return this.modelAssignments().writing;
  }

  private async writeAssignments(assignments: ModelAssignments): Promise<void> {
    // The roles are one part of the product's writer settings: the owner reads the stored object inside its critical
    // section and keeps every setting this method does not own, so removing the last role never deletes the editorial
    // bound beside it (madarch-ztyq.9) and a bound saved meanwhile is not written away.
    await this.updateSettings((body) => {
      delete body.agent;
      delete body.model;
      delete body.reasoning;
      delete body.roles;
      if (assignments.writing !== null) {
        body.agent = assignments.writing.agent;
        if (assignments.writing.model !== undefined) body.model = assignments.writing.model;
        if (assignments.writing.reasoning !== undefined) body.reasoning = assignments.writing.reasoning;
      }
      const roles: Record<string, ModelPair> = {};
      if (assignments.classification !== null) roles.classification = assignments.classification;
      if (assignments.analysis !== null) roles.analysis = assignments.analysis;
      if (assignments.editing !== null) roles.editing = assignments.editing;
      if (Object.keys(roles).length > 0) body.roles = roles;
    }, { removeWhenEmpty: true });
  }

  /** The agent the reader chose for this product, or null; a file that names an agent madarch does not offer is an error naming it. */
  chosenAgent(): { id: string; label: string; model?: string; reasoning?: string } | null {
    const record = this.choiceRecord();
    if (record === null) return null;
    const entry = adapterOf(record.agent)!;
    return { id: entry.id, label: entry.label, ...(record.model === undefined ? {} : { model: record.model }), ...(record.reasoning === undefined ? {} : { reasoning: record.reasoning }) };
  }

  private readonly choices = new Map<string, { at: number; answer: { ok: true; choices: AgentChoices } | { ok: false; message: string } }>();
  private readonly asking = new Map<string, Promise<{ ok: true; choices: AgentChoices } | { ok: false; message: string }>>();

  /** The roles and the pair each resolves to; unassigned roles carry their fallback note. */
  modelRoles(): ModelRoleView {
    return resolveModelRoles(this.modelAssignments());
  }

  /**
   * Every current node and edge with its verdict, reason and the rule or judge
   * that decided it (madarch-mwhd.1). The first run reuses every unchanged
   * cached entry; a run whose snapshot, roles and budgets all match is read
   * from the cache without touching the graph or starting a judge.
   */
  graphVerdicts(options: { force?: boolean } = {}): Promise<GraphVerdictProductView> {
    if (this.verdictRun !== undefined) return this.verdictRun;
    const run = this.graphVerdictsOne(options.force === true).finally(() => { this.verdictRun = undefined; });
    this.verdictRun = run;
    return run;
  }

  private async graphVerdictsOne(force: boolean): Promise<GraphVerdictProductView> {
    const signal = this.publicationWait.signal;
    signal.throwIfAborted();
    const file = graphVerdictFile(this.storeFolder());
    const state = readGraphVerdictState(file);
    const roles = this.modelRoles();
    // The validation owns its connection for the snapshot: the reader's owner may be closed as idle after the fill,
    // while this validation is still starting (the fill role and the api role have different lifetimes).
    const owner = await createDatabaseOwner({ store: storeDatabasePath(this.storeFolder()), connectOnly: true });
    let snapshot: Awaited<ReturnType<typeof loadGraphSnapshot>>;
    try {
      const manifest = await owner.run(async (tx) => await readPublishedManifest(tx));
      const kinds = manifest === undefined ? undefined : graphKindsOf(manifest);
      const reader = new GraphReader(owner, this.validAt, undefined, undefined, kinds?.declared, kinds?.generated, kinds?.edges, manifest === undefined ? undefined : graphContractOf(manifest));
      snapshot = await loadGraphSnapshot(reader, signal);
    } finally { await owner.close().catch(() => undefined); }
    const jev = this.options.graphJev ?? null;
    const judgeFor = this.options.graphJudgeFor ?? ((pair, role) => acpGraphJudge(pair, role, {
      env: this.env,
      ...(this.options.errorLog === undefined ? {} : { progress: (line: string) => this.options.errorLog?.(`the graph ${role} judge: ${line}`) }),
    }));
    const fingerprint = graphVerdictFingerprint({
      snapshot,
      roles,
      budgets: state.budgets,
      validatorVersion: GRAPH_VERDICT_VALIDATOR_VERSION,
      hasJev: jev !== null,
      hasJudge: true,
      ...(this.options.graphJevVersion === undefined ? {} : { jevVersion: this.options.graphJevVersion }),
    });
    // The whole-result shortcut is only safe when nothing is waiting: a budget deferral or a failed judge is work the
    // next run must take up, even when the snapshot has not changed (madarch-mwhd.1 finding 3).
    if (!force && state.cache !== undefined && state.cache.fingerprint === fingerprint && state.cache.validatorVersion === GRAPH_VERDICT_VALIDATOR_VERSION && !graphVerdictsRunnable(state.cache)) {
      const rows = graphVerdictRows(state.cache);
      return {
        file,
        budgets: state.budgets,
        rows,
        report: graphVerdictReport(rows, state.budgets, GRAPH_VERDICT_VALIDATOR_VERSION, state.cache.generatedAt),
        metrics: { checked: 0, reused: rows.length, judgeItems: 0, modelCalls: 0 },
        cached: true,
      };
    }
    const readEvidence = async (path: string, address?: GraphEvidenceAddress): Promise<GraphEvidenceContent | undefined> => {
      signal.throwIfAborted();
      return await this.evidenceAt(path, address);
    };
    const result = await runGraphVerdicts({
      snapshot,
      signal,
      roles,
      budgets: state.budgets,
      readEvidence,
      ...(state.cache === undefined ? {} : { previous: state.cache }),
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      ...(jev === null ? {} : { jev }),
      ...(this.options.graphJevVersion === undefined ? {} : { jevVersion: this.options.graphJevVersion }),
      judgeFor,
    });
    signal.throwIfAborted();
    writeGraphVerdictState(file, result.cache);
    return { file, budgets: state.budgets, rows: result.rows, report: result.report, metrics: result.metrics, cached: false };
  }

  /** The budgets and, when they exist, the counts from the last run; reading this starts no judge. */
  graphVerdictSettings(): { file: string; budgets: GraphVerdictBudgets; report?: GraphVerdictReport } {
    const file = graphVerdictFile(this.storeFolder());
    const state = readGraphVerdictState(file);
    if (state.cache === undefined) return { file, budgets: state.budgets };
    const rows = graphVerdictRows(state.cache);
    return { file, budgets: state.budgets, report: graphVerdictReport(rows, state.budgets, state.cache.validatorVersion, state.cache.generatedAt) };
  }

  /** Saves what one run may judge. Both are whole numbers, 0 or more; no verdict is thrown away. */
  setGraphVerdictBudgets(itemsPerRun: number, modelCallsPerRun: number): { ok: true; budgets: GraphVerdictBudgets } | { ok: false; status: number; message: string } {
    if (!Number.isInteger(itemsPerRun) || itemsPerRun < 0) return { ok: false, status: 400, message: `"itemsPerRun" is ${JSON.stringify(itemsPerRun)}: a whole number of items, 0 or more` };
    if (!Number.isInteger(modelCallsPerRun) || modelCallsPerRun < 0) return { ok: false, status: 400, message: `"modelCallsPerRun" is ${JSON.stringify(modelCallsPerRun)}: a whole number of judge calls, 0 or more` };
    if (this.running !== undefined && (this.writer.state === 'running' || this.writer.state === 'waiting')) return { ok: false, status: 409, message: 'a fill with an agent is running; the graph verdict budgets change after it ends' };
    const budgets = { itemsPerRun, modelCallsPerRun };
    writeGraphVerdictBudgets(graphVerdictFile(this.storeFolder()), budgets);
    this.notify();
    return { ok: true, budgets };
  }

  /**
   * The models and reasoning levels one agent reports over ACP (never a list madarch holds), kept for five minutes.
   * `fresh` asks again. The writing role's caller uses `agentChoices`; a role assignment asks its own agent.
   */
  private async agentChoicesFor(id: string, fresh = false): Promise<{ ok: true; agent: { id: string; label: string }; choices: AgentChoices } | { ok: false; message: string }> {
    const entry = adapterOf(id);
    if (entry === undefined) return { ok: false, message: `src/knowledge/product.ts: ${JSON.stringify(id)} is not an agent madarch offers` };
    const kept = this.choices.get(id);
    let answer = kept !== undefined && !fresh && Date.now() - kept.at < 5 * 60_000 ? kept.answer : undefined;
    if (answer === undefined) {
      // One question at a time per agent: asks that arrive meanwhile share its answer, so a page opened twice starts one process.
      let asking = this.asking.get(id);
      if (asking === undefined) {
        asking = (this.options.choicesQuery ?? queryAgentChoices)(id, this.env).finally(() => this.asking.delete(id));
        this.asking.set(id, asking);
      }
      answer = await asking;
      if (answer.ok) this.choices.set(id, { at: Date.now(), answer });
    }
    return answer.ok ? { ok: true, agent: { id: entry.id, label: entry.label }, choices: answer.choices } : { ok: false, message: answer.message };
  }

  async agentChoices(fresh = false): Promise<{ ok: true; agent: { id: string; label: string }; choices: AgentChoices } | { ok: false; message: string }> {
    const chosen = this.chosenAgent();
    if (chosen === null) return { ok: false, message: 'no agent is chosen for this product: choose one to see the models it offers' };
    return await this.agentChoicesFor(chosen.id, fresh);
  }

  /** The models one named agent reports, for assigning a role to that agent (madarch-j6ho.2). */
  async agentChoicesForRole(id: string, fresh = false): Promise<{ ok: true; agent: { id: string; label: string }; choices: AgentChoices } | { ok: false; message: string }> {
    return await this.agentChoicesFor(id, fresh);
  }

  /**
   * Saves the model and reasoning level the reader chose, beside the agent. A value the agent does not report is refused:
   * the agent's own list is asked now and is the only one there is. `null` returns to the agent's own.
   */
  async chooseModel(model: string | null | undefined, reasoning: string | null | undefined): Promise<{ ok: true; chosen: { id: string; label: string; model?: string; reasoning?: string } } | { ok: false; status: number; message: string }> {
    const turn = this.choosing.then(() => this.chooseModelOne(model, reasoning), () => this.chooseModelOne(model, reasoning));
    this.choosing = turn;
    return turn;
  }

  private async chooseModelOne(model: string | null | undefined, reasoning: string | null | undefined): Promise<{ ok: true; chosen: { id: string; label: string; model?: string; reasoning?: string } } | { ok: false; status: number; message: string }> {
    if (this.running !== undefined && (this.writer.state === 'running' || this.writer.state === 'waiting')) return { ok: false, status: 409, message: 'a fill with an agent is running; the choice changes after it ends' };
    const record = this.choiceRecord();
    if (record === null) return { ok: false, status: 409, message: 'no agent is chosen for this product: choose one first' };
    let next: ModelPair = modelPair(record);
    const asked = model !== undefined && model !== null || reasoning !== undefined && reasoning !== null;
    const offered = asked ? await this.agentChoices(true) : undefined;
    if (offered !== undefined && !offered.ok) return { ok: false, status: 502, message: offered.message };
    // The query took time: a fill may have started meanwhile, and its agent must not meet a choice written under it.
    if (this.running !== undefined && (this.writer.state === 'running' || this.writer.state === 'waiting')) return { ok: false, status: 409, message: 'a fill with an agent started while the agent was asked; the choice changes after it ends' };
    for (const [field, value, choice] of [['model', model, offered?.ok ? offered.choices.model : null], ['reasoning', reasoning, offered?.ok ? offered.choices.reasoning : null]] as const) {
      if (value === undefined) continue;
      if (value === null) { const { [field]: _gone, ...rest } = next; next = rest as typeof next; continue; }
      if (choice === null || choice === undefined) return { ok: false, status: 409, message: `the agent reports no ${field === 'model' ? 'model' : 'reasoning level'} to choose` };
      if (!choice.values.some((entry) => entry.value === value)) return { ok: false, status: 400, message: `"${field}" is ${JSON.stringify(value)}, which the agent does not report; it reports ${choice.values.map((entry) => entry.value).join(', ')}` };
      next = { ...next, [field]: value };
    }
    await this.writeAssignments({ ...this.modelAssignments(), writing: next });
    this.notify();
    return { ok: true, chosen: this.chosenAgent()! };
  }

  agentOffers(): Promise<AgentOffer[]> {
    return offersWithVersions(this.env);
  }

  /**
   * The reader's choice of the agent that writes the pages. `install` is the reader's yes to fetching the agent's
   * adapter when it is not here; without it an agent that is not installed is refused, in words. Nothing runs.
   */
  chooseAgent(id: string | null, install: boolean): Promise<{ ok: true; agent: { id: string; label: string } | null } | { ok: false; status: number; message: string }> {
    // One change of the choice at a time: two asks never write the one file together.
    const turn = this.choosing.then(() => this.chooseOne(id, install), () => this.chooseOne(id, install));
    this.choosing = turn;
    return turn;
  }

  private async chooseOne(id: string | null, install: boolean): Promise<{ ok: true; agent: { id: string; label: string } | null } | { ok: false; status: number; message: string }> {
    if (this.running !== undefined && (this.writer.state === 'running' || this.writer.state === 'waiting')) return { ok: false, status: 409, message: 'a fill with an agent is running; the choice changes after it ends' };
    if (id === null) {
      await this.writeAssignments({ ...this.modelAssignments(), writing: null });
      this.notify();
      return { ok: true, agent: null };
    }
    const entry = adapterOf(id);
    if (entry === undefined) return { ok: false, status: 400, message: `"agent" is ${JSON.stringify(id)}: madarch offers claude-code and codex` };
    const offer = offers(this.env).find((candidate) => candidate.id === id)!;
    if (!offer.installed) {
      if (!install) return { ok: false, status: 409, message: `the ${entry.label} adapter is not installed: say yes to install it into ${offer.install?.kind === 'npm' ? offer.install.folder : 'madarch\'s agents folder'}` };
      if (this.installing !== undefined) return { ok: false, status: 409, message: 'an adapter is being installed; wait for it to end' };
      const work = installAdapter(id, this.env);
      this.installing = work;
      let result: Awaited<typeof work>;
      try {
        result = await work;
      } finally {
        this.installing = undefined;
      }
      if (!result.ok) return { ok: false, status: 502, message: result.message };
    }
    // The model and the reasoning level belong to the agent they were chosen for: the same agent keeps them, another starts clean.
    const before = this.choiceRecord();
    const writing = modelPair(before !== null && before.agent === id ? before : { agent: id });
    await this.writeAssignments({ ...this.modelAssignments(), writing });
    this.notify();
    return { ok: true, agent: { id: entry.id, label: entry.label } };
  }

  /**
   * Assigns one role to an (agent, model) pair, or removes the assignment with `null` (madarch-j6ho.2). The role is
   * asked for by name; the pair is stored under it, never chosen by a feature. An agent that is not installed is
   * refused unless the reader said yes to fetching its adapter. A model the agent does not report is refused.
   */
  chooseRole(role: string, id: string | null, model?: string | null, reasoning?: string | null, install = false): Promise<{ ok: true; role: ModelRole; pair: ModelPair | null } | { ok: false; status: number; message: string }> {
    const turn = this.choosing.then(() => this.chooseRoleOne(role, id, model, reasoning, install), () => this.chooseRoleOne(role, id, model, reasoning, install));
    this.choosing = turn;
    return turn;
  }

  private async chooseRoleOne(role: string, id: string | null, model: string | null | undefined, reasoning: string | null | undefined, install: boolean): Promise<{ ok: true; role: ModelRole; pair: ModelPair | null } | { ok: false; status: number; message: string }> {
    if (!isModelRole(role)) return { ok: false, status: 400, message: `"role" is ${JSON.stringify(role)}: the roles are writing, classification and analysis` };
    if (this.running !== undefined && (this.writer.state === 'running' || this.writer.state === 'waiting')) return { ok: false, status: 409, message: 'a fill with an agent is running; the role changes after it ends' };
    if (id === null) {
      await this.writeAssignments({ ...this.modelAssignments(), [role]: null });
      this.notify();
      return { ok: true, role, pair: null };
    }
    const entry = adapterOf(id);
    if (entry === undefined) return { ok: false, status: 400, message: `"agent" is ${JSON.stringify(id)}: madarch offers claude-code, codex, opencode and omp` };
    const offer = offers(this.env).find((candidate) => candidate.id === id)!;
    if (!offer.installed) {
      if (!install) return { ok: false, status: 409, message: `the ${entry.label} adapter is not installed: say yes to install it into ${offer.install?.kind === 'npm' ? offer.install.folder : 'madarch\'s agents folder'}` };
      if (this.installing !== undefined) return { ok: false, status: 409, message: 'an adapter is being installed; wait for it to end' };
      const work = installAdapter(id, this.env);
      this.installing = work;
      let result: Awaited<typeof work>;
      try { result = await work; } finally { this.installing = undefined; }
      if (!result.ok) return { ok: false, status: 502, message: result.message };
    }
    const assignments = this.modelAssignments();
    const previous = assignments[role];
    let next = modelPair(previous !== null && previous.agent === id ? previous : { agent: id });
    const asked = model !== undefined && model !== null || reasoning !== undefined && reasoning !== null;
    const offered = asked ? await this.agentChoicesFor(id, true) : undefined;
    if (offered !== undefined && !offered.ok) return { ok: false, status: 502, message: offered.message };
    for (const [field, value, choice] of [['model', model, offered?.ok ? offered.choices.model : null], ['reasoning', reasoning, offered?.ok ? offered.choices.reasoning : null]] as const) {
      if (value === undefined) continue;
      if (value === null) { const { [field]: _gone, ...rest } = next; next = rest as typeof next; continue; }
      if (choice === null || choice === undefined) return { ok: false, status: 409, message: `the agent reports no ${field === 'model' ? 'model' : 'reasoning level'} to choose` };
      if (!choice.values.some((candidate) => candidate.value === value)) return { ok: false, status: 400, message: `"${field}" is ${JSON.stringify(value)}, which the agent does not report; it reports ${choice.values.map((candidate) => candidate.value).join(', ')}` };
      next = { ...next, [field]: value };
    }
    await this.writeAssignments({ ...assignments, [role]: next });
    this.notify();
    return { ok: true, role, pair: next };
  }

  writerState(): WriterState {
    return this.writer;
  }

  /** What a reset would remove and keep, for the confirmation; nothing is changed. */
  async resetPlan(): Promise<ResetPlan> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    try {
      const { graph, manifest } = await this.graphAndManifest();
      return await planReset(product.folder, this.storeFolder(), graph, manifest, this.options.storeRoot);
    } catch (error) {
      if (error instanceof WikiReadError) throw error;
      throw new WikiReadError(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Starts the product's knowledge over: the reader and the graph store go, and the pages the writer produced (see
   * `reset.ts`). Refused while a fill runs. The wiki then reads as an empty product.
   */
  async reset(expected?: ResetPlan): Promise<{ ok: true; plan: ResetPlan } | { ok: false; message: string }> {
    const place = `${this.options.productFolder}:1:`;
    if (this.running !== undefined) return { ok: false, message: `${place} a fill of this product is running; start over after it ends` };
    if (this.resetting) return { ok: false, message: `${place} this product is already being started over` };
    const product = this.product();
    if ('message' in product) return { ok: false, message: product.message };
    this.resetting = true;
    try {
      const owner: DatabaseOwner = await this.open();
      if (await authoredHistoryPresent(owner)) return { ok: false, message: `${this.storeFolder()}:1: this store holds person-authored history. Start over is refused to preserve authored data and its journal; export a backup and use a preserving migration instead.` };
      if (await readLiveRun(owner, product.name) !== null) return { ok: false, message: `${place} a fill of this product is running; start over after it ends` };
      const manifests = validateProductManifests(product.folder);
      if (!manifests.ok) return { ok: false, message: manifests.findings.map((finding) => `${finding.file}:${finding.line}: ${finding.message}`).join('\n') };
      const contract = withManifestContract(manifests.value === undefined ? EMPTY_CONTRACT : graphContractOf(manifests.value.manifest));
      const { graph: resetGraph, manifest: resetManifest } = await this.graphAndManifest();
      const plan = await planReset(product.folder, this.storeFolder(), resetGraph, resetManifest, this.options.storeRoot);
      if (expected !== undefined && (['store', 'agentPages', 'keptPages', 'unansweredQuestions', 'keptAnswers'] as const).some((key) => JSON.stringify(expected[key]) !== JSON.stringify(plan[key]))) return { ok: false, message: `${place} reset inputs changed since the preview; request a new preview: nothing was removed` };
      await applyReset(product.folder, plan, { resetStore: async () => {
        await this.swapping;
        await this.opening;
        await this.verdictRun;
        // A listing still walking holds the store's connections and reads the store this reset replaces: every one
        // ends here, and the reset waits until they all have (ALX-2100).
        const listings = [...this.problemsReads];
        for (const listing of listings) listing.cancel(new Error('the store this listing read is being started over'));
        await Promise.allSettled(listings.map((listing) => listing.promise));
        const held = this.fillQueue;
        this.fillQueue = undefined;
        if (held !== undefined) await held.stop();
        await this.storeOpening?.then((owner) => owner?.close());
        this.storeOpening = undefined;
        this.reader = undefined;
        this.fillStateMemo = undefined;
        this.fillRunListMemo = undefined;
        this.opening = undefined;
        await requestStoreReset(storeDatabasePath(this.storeFolder()), contract);
        const fresh = await createDatabaseOwner({ store: storeDatabasePath(this.storeFolder()), connectOnly: true });
        try {
          if (manifests.value !== undefined) await publishValidatedManifests(fresh, manifests.value);
        } finally { await fresh.close(); }
      } });
      this.generation += 1;
      this.storeStamp = undefined;
      this.announcedStoreStamp = undefined;
      this.countsMemo = undefined;
      this.manifestMemo = undefined;
      this.kindCountsCache.clear();
      this.problemsCache.clear();
      this.problemsSummaryCache = undefined; this.problemsGroupPageCache.clear();
      this.pins.clear();
      this.fill = { state: 'idle' };
      this.fillRun = undefined;
      this.fillRunId = undefined;
      this.pausedRun = undefined;
      this.pauseRestored = false;
      this.changedPages = undefined;
      this.changedLoaded = false;
      this.writer = { state: 'idle', agent: null, units: [] };
      this.notify();
      return { ok: true, plan };
    } catch (error) {
      return { ok: false, message: `${place} ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      this.resetting = false;
    }
  }

  /**
   * «Start from scratch»: the pages the agent wrote, the graph and the reader go, and a fresh fill starts. The product's
   * own files — its manifest and templates — stay as the repository holds them: the engine keeps no copy of them.
   */
  async startFresh(expected?: ResetPlan): Promise<{ ok: true; plan: ResetPlan; fill: FillState; fillRefused?: string } | { ok: false; message: string }> {
    const done = await this.reset(expected);
    if (!done.ok) return done;
    const chosen = this.chosenAgent();
    const started = await this.startFill(chosen === null ? {} : { expectAgent: chosen.id });
    return started.started ? { ok: true, plan: done.plan, fill: started.fill } : { ok: true, plan: done.plan, fill: this.fill, fillRefused: started.message };
  }

  /**
   * What the product settings page shows: the agent and the model chosen for it, the page language, the writer's bounds,
   * and where the product's files and its derived store are on this machine.
   */
  async settingsView(): Promise<{
    product: { name: string; id: string };
    folder: string;
    store: string;
    language: string;
    chosenAgent: { id: string; label: string; model?: string; reasoning?: string } | null;
    /** Every role, its resolved pair and a visible note when it falls back (madarch-j6ho.2). */
    roles: ModelRoleView;
    /** The name every agent madarch offers is known by, so a page names an agent before it has read the agents (madarch-j6ho.2). */
    agentNames: Record<string, string>;
    bounds: WriterBounds;
    /** The optional soft pause a fill takes once it observed this many tokens; null when the pause is off. */
    pauseAfterTokens: number | null;
    /** The token limit a preparation form starts from; null for no limit (ALX-3946). */
    tokenCap: number | null;
    /** The retries per unit a preparation form starts from; null for the engine's own number (ALX-3946). */
    retries: number | null;
    busy: boolean;
  }> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const read = await this.manifestRead(product.folder);
    return {
      product: { name: product.name, id: product.id },
      folder: product.folder,
      store: this.storeFolder(),
      language: read.present ? read.manifest.language ?? 'en' : 'en',
      chosenAgent: this.chosenAgent(),
      roles: this.modelRoles(),
      agentNames: Object.fromEntries(WRITER_AGENTS.map((id) => [id, adapterOf(id)?.label ?? id])),
      bounds: { ...WRITER_BOUNDS, editorialRequestsPerPage: this.editorialRequestsPerPage() },
      /** The optional pause a fill takes after this many tokens; null when it is off (owner's decision, 2026-11-30). */
      pauseAfterTokens: this.pauseAfterTokens(),
      /** The bounds this product's preparation form starts from; the run itself carries what its press names (ALX-3946). */
      tokenCap: this.runTokenCap(),
      retries: this.runRetries(),
      busy: this.running !== undefined,
    };
  }

  /** Saves the language the pages are written in (the manifest's `language:`); the next refresh writes the pages again in it. */
  async setLanguage(language: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const product = this.product();
    if ('message' in product) return { ok: false, message: product.message };
    if (!Object.keys(CONTENT_LANGUAGES).includes(language)) return { ok: false, message: `"language" is ${JSON.stringify(language)}: the pages are written in ${Object.keys(CONTENT_LANGUAGES).join(' or ')}` };
    // Pages written before the language of the pages was recorded are in the language the manifest names now: say so before
    // it changes, or the next refresh compares the new language with itself and rewrites nothing.
    const read = await this.manifestRead(product.folder);
    const current = read.present ? read.manifest.language ?? 'en' : 'en';
    if (current !== language && this.pagesLanguage() === undefined && read.present) {
      const file = join(this.storeFolder(), 'pages-language.json');
      try {
        withSpanSync('fs.mkdir', { 'file.path': dirname(file) }, () => mkdirSync(dirname(file), { recursive: true }));
        withSpanSync('fs.write', { 'file.path': file, 'file.bytes': Buffer.byteLength(`${JSON.stringify({ language: current })}\n`) }, () => writeFileSync(file, `${JSON.stringify({ language: current })}\n`, 'utf8'));
      } catch (error) {
        return { ok: false, message: `${file}: the language the pages are in now could not be recorded, so the language was not changed: ${(error as Error).message}` };
      }
    }
    const failure = await publishCatalogueLanguage(await this.open(), product.folder, language);
    if (failure !== undefined) return { ok: false, message: failure };
    this.manifestMemo = undefined;
    this.notify();
    return { ok: true };
  }

  /** Resolves when the running fill has ended; for tests and for a clean stop. */
  async settled(): Promise<void> {
    await this.running;
  }

  // ---- reads -----------------------------------------------------------------------------

  /** The graph revision the answers stand on: the store's publication stamp, or '' before the store is open. */
  private async graphRevision(owner?: DatabaseOwner): Promise<string> {
    const target = owner ?? this.reader?.owner;
    if (target === undefined) return '';
    try {
      return await readStoreStamp(target);
    } catch {
      return '';
    }
  }

  /** The language the writer last wrote the pages in whole, as kept beside the store; absent when none was recorded. */
  private pagesLanguage(): string | undefined {
    try {
      const language = (JSON.parse(withSpanSync('fs.read', { 'file.path': join(this.storeFolder(), 'pages-language.json') }, (span) => { const result = readFileSync(join(this.storeFolder(), 'pages-language.json'), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(result)); return result; })) as { language?: unknown }).language;
      return typeof language === 'string' ? language : undefined;
    } catch {
      return undefined;
    }
  }

  /** The run last recorded as finished, with the start that tells it from an earlier one; absent when none was recorded. */
  private lastFill(): { startedAt: string | null; finishedAt: string } | undefined {
    try {
      const kept = JSON.parse(withSpanSync('fs.read', { 'file.path': join(this.storeFolder(), 'last-fill.json') }, (span) => { const result = readFileSync(join(this.storeFolder(), 'last-fill.json'), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(result)); return result; })) as { startedAt?: unknown; finishedAt?: unknown };
      if (typeof kept.finishedAt !== 'string') return undefined;
      if (kept.startedAt !== undefined && kept.startedAt !== null && typeof kept.startedAt !== 'string') return undefined;
      return { startedAt: typeof kept.startedAt === 'string' ? kept.startedAt : null, finishedAt: kept.finishedAt };
    } catch {
      return undefined;
    }
  }

  /**
   * The product's state as one poll reads it (decision 0036, section 8): who it is and the language it writes, its
   * groups, purposes and roles, the repositories and what each was filled to, the fill and the writer, the chosen agent,
   * and each kind the manifest declares with its count from one graph query. The page layer this used to describe is
   * gone: pages and their data are read through `/graphql` (sections 2 to 5), and no kind's name stands here.
   */
  async status(): Promise<WikiStatus> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const publication = manifestPublicationState(this.folder);
    if (publication !== undefined && publication.status !== 'published') {
      const body = this.localStatus(product);
      // A poll reads no byte of a run's trace (ALX-2211): the run's own page is where its trace is asked for.
      const run = await this.runViewOf(undefined, undefined, { traces: false });
      return { ...body, fill: { ...body.fill, ...(run === null ? {} : { run }) }, publication: publication.status, ...(publication.status === 'failed' ? { publicationMessage: publication.message } : {}) };
    }
    // An unfilled product opens no store merely to answer a poll: without one, the manifest is the checkout's own file.
    const stored = existsSync(storeDatabasePath(this.storeFolder()));
    if (!stored) return { ...this.localStatus(product), publication: 'published' };
    const owner = await this.open();
    const openedSeq = this.reader?.seq ?? 0;
    // Reading an existing store can overlap its catalogue and counts with restoring the run. If following
    // the run finds a publication, that newer reader must supply the facts stated in the response.
    const openingFacts = this.fillRunId === undefined && this.storeStamp !== undefined
      ? this.statusFacts(owner, product.folder, openedSeq) : undefined;
    void openingFacts?.catch(() => undefined);
    await this.followStoreFill();
    this.restorePause();
    // The revision this poll answers is the one it started at: a publication during the manifest read moves the reader
    // to a later revision, and these counts must not be remembered under that later one.
    const statusSeq = this.reader?.seq ?? 0;
    const activeRunId = this.fillRunId;
    const runSnapshot = this.fillStateMemo;
    const facts = openingFacts !== undefined && statusSeq === openedSeq
      ? openingFacts : this.statusFacts(this.reader?.owner ?? owner, product.folder, statusSeq);
    // A concurrent poll can observe another publication while this one answers. Its run and progress stay together.
    const [run, { read, counts, kinds }] = await Promise.all([
      this.runViewOf(undefined, runSnapshot, { traces: false }).catch(() => null),
      facts,
    ]);
    const runId = activeRunId ?? run?.runId;
    const outcomes = runId === undefined || runSnapshot?.owner !== owner ? undefined : runSnapshot.outcomes.get(runId);
    const fill = await this.statusFill(activeRunId, { counts, run, outcomes }, runSnapshot);
    const manifestFile = join(product.folder, KINDS_FILE);
    const base: WikiStatus = {
      product: { name: product.name, id: product.id },
      // Three states, never mixed: the file is absent (`no-manifest`), it stands in the repository but no fill has read
      // it into the graph yet (`not-filled`), or the graph holds it (`ok`).
      manifest: read.present ? 'not-filled' : this.localStatus(product).manifest,
      manifestFile,
      manifestGuide: MANIFESTS_GUIDE,
      language: read.present ? read.manifest.language ?? 'en' : 'en',
      kinds: [],
      groups: read.present ? groupViews(read.manifest) : [],
      repositories: this.repositories(read.present ? read.manifest.productIdentity : undefined).map((repo) => ({ name: repo.name, filled: (this.pins.get(repo.name)?.filledCommits ?? 0) > 0 })),
      filled: runSnapshot?.snapshot.runs.some(run => run.state === 'succeeded') ?? false,
      incomplete: [...this.pins.values()].some((pin) => pin.filledCommits < pin.commits || pin.commits === 0) || fill.state === 'stopped' || fill.runPhase === 'stopped' || fill.runPhase === 'partial' || run?.state === 'cancelled' || run?.state === 'completed_partial',
      fill,
      writer: this.writerOf(),
      bounds: { ...WRITER_BOUNDS, editorialRequestsPerPage: this.editorialRequestsPerPage() },
      chosenAgent: this.chosenAgent(),
      roles: {},
      publication: 'published',
    };
    if (!read.present) return base;
    const manifest = read.manifest;
    return {
      ...base,
      manifest: base.filled ? 'ok' : 'not-filled',
      purposes: manifest.purposes === undefined ? undefined : [...manifest.purposes.values()].sort((a, b) => a.order - b.order || byCodePoint(a.id, b.id)).map((purpose) => ({ id: purpose.id, labels: { ...purpose.labels }, order: purpose.order, kinds: [...manifest.kinds.values()].filter((kind) => kind.purpose === purpose.id).map((kind) => kind.name) })),
      roles: Object.fromEntries([...manifest.roles.values()].map((role) => [role.name, { ...(role.open === undefined ? {} : { open: [...role.open] }), lead: [...role.lead] }])),
      kinds,
    };
  }

  private async statusFacts(owner: DatabaseOwner, folder: string, seq: number) {
    const pins = this.pinSnapshot;
    const manifest = pins?.owner === owner && pins.stamp === this.storeStamp
      ? Promise.resolve({present: true, manifest: pins.manifest} as const) : this.manifestRead(folder);
    const [read, counts, kinds] = await Promise.all([
      manifest, this.repositoryCounts(),
      manifest.then(snapshot => snapshot.present ? this.kindCounts(owner, snapshot.manifest, seq) : []),
    ]);
    return {read, counts, kinds};
  }

  /**
   * The kinds the manifest holds and the count of each, from one graph query over the generated tables (section 8). A
   * manifest that declares a catalogue names every entry of it, catalogue-only ones included: the wiki's menu is the
   * product's whole map, and a kind nothing filled yet stands with a count of zero.
   */
  private async kindCounts(owner: DatabaseOwner, manifest: KindsManifest, seq: number): Promise<WikiStatus['kinds']> {
    const names = manifest.catalog === undefined ? [...manifest.kinds.keys()] : [...manifest.catalog.kinds.keys()];
    const kinds = graphKindsOf(manifest);
    const wanted = new Set(names);
    const generated = new Map([...kinds.generated].filter(([name]) => wanted.has(name)));
    const reader = new GraphReader(owner, this.validAt, undefined, undefined, kinds.declared, generated, kinds.edges, graphContractOf(manifest));
    return await withSpan('knowledge.kindCounts', { 'knowledge.seq': seq }, async span => {
      let cached = true;
      try {
        const rows = await this.kindCountsCache.counts(seq, async () => {
          cached = false;
          return await reader.kindCounts();
        });
        const counts = new Map(rows.map((one) => [one.kind, one.count] as const));
        const result = names.map((kind) => ({ kind, count: counts.get(kind) ?? 0 }));
        span.setAttributes({ 'knowledge.cache.hit': cached, 'knowledge.kinds': JSON.stringify(result.map(row => row.kind)), 'knowledge.counts': JSON.stringify(result.map(row => row.count)) });
        return result;
      } catch (error) {
        span.setAttributes({ 'knowledge.cache.hit': cached, 'error.type': error instanceof Error ? error.name : typeof error, 'error.message': error instanceof Error ? error.message : String(error), 'error.stack': error instanceof Error ? error.stack ?? '' : '' });
        // A read that failed is no revision's answer: the poll says zero now, and the next poll reads again.
        return names.map((kind) => ({ kind, count: 0 }));
      }
    });
  }

  /** The writer's state as the poll states it: what it does and the plan it holds, never the units it has done. */
  private writerOf(): WikiStatus['writer'] {
    const { units: _units, ...state } = this.writer;
    return state;
  }

  /**
   * The fill the poll shows: live while it runs, and the store's last finish once it is idle and every repository is
   * filled. The counts are the run's own, never a second count kept here.
   *
   * The live progress is the run's durable journal in the graph (ALX-2182): a poll reads no byte of the run's raw
   * trace, so a machine's retention may expire it while the poll keeps answering, and the trace stays the detailed
   * record an engineer asks for by name (`src/obs/progress.ts`).
   */
  private async statusFill(activeRunId: string | undefined, fields: { counts: FillState['counts']; run: FillRunView | null; outcomes: FillState['outcomes'] }, memo: KnowledgeProduct['fillStateMemo']): Promise<WikiStatus['fill']> {
    const progress = this.fill.state === 'running' && activeRunId !== undefined && activeRunId === this.fillRunId
      && memo?.progress?.runId === activeRunId ? memo.progress.view : undefined;
    const sameRun = activeRunId === this.fillRunId;
    const run = sameRun && fields.run !== null ? { run: fields.run } : {};
    // The bounds the run's record holds (madarch-huq3.2): a run this process adopted from the store says what its press
    // limited it to, and what its planning made of that limit.
    const boundsRunId = activeRunId ?? fields.run?.runId;
    const stored = boundsRunId === undefined ? undefined : memo?.bounds.get(boundsRunId);
    const limits = stored === undefined || (stored.maxUnits === null && stored.retries === null)
      ? undefined : { maxUnits: stored.maxUnits, retries: stored.retries };
    if (this.fill.state === 'running') {
      return { ...this.fill, ...(this.fillRunId === undefined ? {} : { runId: this.fillRunId }), ...(sameRun && progress !== undefined ? { progress } : {}), ...(limits === undefined ? {} : { limits }), ...run };
    }
    const extras = {
      ...(fields.counts === undefined ? {} : { counts: fields.counts }),
      ...(limits === undefined ? {} : { limits }),
      ...(sameRun && fields.outcomes !== undefined ? { outcomes: fields.outcomes } : {}),
      ...(this.fill.state === 'failed' && this.fill.message !== undefined ? { error: this.errorOf(this.fill.message) } : {}),
      ...run,
    };
    const ended: WikiStatus['fill'] = { ...this.fill, ...extras };
    const incomplete = [...this.pins.values()].some((pin) => pin.filledCommits < pin.commits || pin.commits === 0) || this.fill.state === 'stopped' || this.fill.runPhase === 'stopped' || this.fill.runPhase === 'partial' || fields.run?.state === 'cancelled' || fields.run?.state === 'completed_partial';
    if (this.fill.state !== 'idle' || this.pins.size === 0 || incomplete) return ended;
    const last = this.lastFill();
    const changed = this.lastChangedPages();
    return {
      state: 'done',
      ...(last?.finishedAt === undefined ? {} : { finishedAt: last.finishedAt }),
      ...(changed === undefined ? {} : { changed }),
      ...extras,
    };
  }

  private countsMemo: { seq: number; counts?: RepositoryCounts } | undefined;

  /**
   * The counts the end state states: the repository the pages show, read from the store once per publication (the old
   * answer read them on every poll; a publication is what moves them).
   */
  private async repositoryCounts(): Promise<RepositoryCounts | undefined> {
    const owner = this.reader?.owner;
    if (owner === undefined || this.pins.size === 0) return undefined;
    const seq = this.reader?.seq ?? 0;
    if (this.countsMemo?.seq === seq) return this.countsMemo.counts;
    const pinned = this.pinSnapshot?.owner === owner ? this.pinSnapshot : undefined;
    const counts = await repositoryCounts(owner, (await readPublishedManifest(owner))?.productIdentity?.repos[0]?.name, this.publishedManifests, pinned).catch(() => undefined);
    if (this.reader?.seq === seq) this.countsMemo = { seq, ...(counts === undefined ? {} : { counts }) };
    return counts;
  }

  /**
   * What a failed run's message names: the file and line the error was raised at, and the path the run was about. The
   * message is the engine's own (`<file>:<line>:<column>: <words>`), so the three are read from it rather than guessed.
   */
  private errorOf(message: string): FillErrorView {
    let at = message.indexOf(':');
    while (at > 0) {
      const line = message.slice(at + 1).split(':');
      if (line.length >= 2 && /^\d+$/u.test(line[0]!) && /^\d+$/u.test(line[1]!)) {
        return { message, file: message.slice(0, at), line: Number(line[0]), path: this.options.productFolder };
      }
      at = message.indexOf(':', at + 1);
    }
    return { message, path: this.options.productFolder };
  }

  /** The status fields that can be read from local product files alone (decision 0036, section 8). */
  private localStatus(product: ProductLocation): Omit<WikiStatus, 'publication' | 'publicationMessage'> {
    const file = join(product.folder, KINDS_FILE);
    return {
      product: { name: product.name, id: product.id },
      manifest: existsSync(file) ? 'not-filled' : 'no-manifest', manifestFile: file, manifestGuide: MANIFESTS_GUIDE,
      language: 'en', kinds: [], groups: [],
      repositories: [],
      filled: false, incomplete: false, fill: this.fill, writer: this.writerOf(),
      bounds: { ...WRITER_BOUNDS, editorialRequestsPerPage: this.editorialRequestsPerPage() },
      chosenAgent: this.chosenAgent(), roles: {},
    };
  }

  /** The graph and the manifest the loop's plan reads: the pages a reset would keep or remove, and the kinds it names. */
  private async graphAndManifest(): Promise<{ graph: GraphReader; manifest: KindsManifest }> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const read = await this.manifestRead(product.folder);
    if (!read.present) throw new WikiReadError(`${join(product.folder, KINDS_FILE)}:1: the product manifest is absent from the graph`);
    const kinds = graphKindsOf(read.manifest);
    const owner: DatabaseOwner = await this.open();
    return { graph: new GraphReader(owner, this.validAt, undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(read.manifest)), manifest: read.manifest };
  }


  /**
   * What the agent spent on one kind (madarch-stm0.4, decision 0035, item 22): every run's model, tokens in and out and
   * cost, per plugin run and field, from graph usage vertices. The kind's page and its Markdown list state it.
   */
  async kindUsage(kind: string): Promise<KindUsageView> {
    return await readKindUsage(await this.open(), kind);
  }

  /**
   * The facts the unit publications the store's run committed since this process last told its readers wrote
   * (madarch-64o5.91), read from the run's own progress after the cursor this process already answered (ALX-2181 — a
   * run's hundredth publication costs the events since the ninety-ninth, never the ninety-nine before it). The kinds the
   * publications wrote are the store's own wake to state, every one of them (ALX-3478): a unit's id names the unit's kind,
   * never the kinds its facts changed, so a list of unit kinds is no account of a movement. Undefined when no unit
   * publication was announced.
   */
  private async announceUnitPublications(runId: string): Promise<number | undefined> {
    const owner = this.reader?.owner;
    if (owner === undefined) return undefined;
    const cursor = this.progressNotice?.runId === runId ? this.progressNotice : undefined;
    const seen = cursor?.seq ?? 0;
    const { events, last } = await readProgressNotices(owner, runId, seen, cursor?.afterStamp);
    let facts = 0;
    let announced = false;
    for (const event of events) {
      if (event.seq <= seen) continue;
      if (kindOfUnit(event.unitId) === undefined) continue;
      announced = true;
      const published = event.summary.match(/published\s+(\d+)\s+facts?/u)?.[1];
      if (published !== undefined) facts += Number(published);
    }
    if (this.progressNotice?.runId === runId && this.progressNotice.seq >= last) return undefined;
    this.progressNotice = { runId, seq: last };
    return announced ? facts : undefined;
  }

  /**
   * The store's own fill state (madarch-8bdc.9): a fill another process runs is answered here as running, and its end is
   * answered as done — two api instances of one server agree about the same fill, and neither has to have pressed it.
   */
  private async followStoreFill(): Promise<void> {
    const owner = this.reader?.owner;
    if (owner === undefined) return;
    // A publication of a fill this process did not run moves the numbers an answer states (madarch-8bdc.9): the store's
    // stamp is read before the answer, and a moved stamp reads its pins and its numbers again.
    const identity = this.product();
    if ('message' in identity) return;
    let memo: NonNullable<KnowledgeProduct['fillStateMemo']>;
    try {
      memo = await this.productFillState(owner, identity.name);
    } catch {
      // The store cannot be read: the answer is what this process last knew.
      return;
    }
    if (this.reader?.owner !== owner) return;
    const moved = this.adoptStoreStamp(owner, memo.snapshot.stamp);
    if (moved) {
      try {
        // A request is what reads the repositories' pins and warms the page templates: the wake path above reads neither,
        // and a request that shows them pays for them once per publication (ALX-2181).
        await this.loadPins(owner).catch(() => undefined);
        void this.warmReader().catch(() => undefined);
      } catch {
        // Retain the last known publication when its reader cannot refresh.
      }
    }
    const { chain, runs } = memo.snapshot;
    const named = chain?.state === 'active' && chain.context.activeRunId !== null
      ? runs.find(run => run.runId === chain.context.activeRunId) ?? null : runs[0] ?? null;
    // Adopting the end that was already present when this reader opened only restores local state. Its
    // opening stamp establishes the cursor, so notifications follow only later progress.
    const namedEnd = named !== null && FINAL_RUN_STATES.includes(named.state) ? memo.ends.get(named.runId) ?? null : null;
    const restoring = !moved && this.openedStoreStamp === memo.snapshot.stamp
      && this.fill.state === 'idle' && this.fillRunId === undefined && namedEnd !== null;
    // Progress is now graph assertions too: every committed progress publication moves the stamp,
    // including one committed after the run transition. An unchanged poll has no new events to read.
    if (named !== null && (moved || this.progressNotice?.runId !== named.runId)) {
      if (restoring) this.progressNotice = { runId: named.runId, seq: 0, afterStamp: memo.snapshot.stamp };
      else {
        // A movement this request finds and the store's wake did not state is told without a list of kinds (ALX-3478):
        // a page that reads none re-reads every kind it shows. Silence would lose the movement, and a shortened list is
        // never sent — the kinds of a movement are the store's own to state, whole.
        const facts = await this.announceUnitPublications(named.runId).catch(() => undefined);
        if (facts !== undefined) this.notifyScopes(['fact'], facts === 0 ? {} : { facts });
      }
    }
    // A run that starts, pauses or ends moves the run's own revision: the run page, the frame's indicator and the
    // sidebar's pending counts read again, once per transition, and the catalogue is not re-read (ALX-2181).
    if (named !== null && (this.lastRunState?.runId !== named.runId || this.lastRunState?.state !== named.state)) {
      this.lastRunState = { runId: named.runId, state: named.state };
      if (!restoring) this.notifyScopes(['run']);
    }
    // A queued request belongs to this process until its runner settles it. The chain may still name the previous
    // run before the worker claims this request; adopting that run would report its old end as this press's result.
    if (this.running !== undefined && this.fillRunId !== undefined && named?.runId !== this.fillRunId) return;
    const live = named !== null && ['created', 'planning', 'running', 'pausing', 'cancelling'].includes(named.state) ? named : null;
    if (named !== null && (named.state === 'paused' || named.state === 'cancelled')) {
      this.fillRunId = named.runId;
      this.fill = {
        state: named.state === 'paused' ? 'paused' : 'stopped', runPhase: named.state === 'paused' ? 'paused' : 'stopped', runId: named.runId,
        startedAt: new Date(named.createdAt).toISOString(),
        ...(named.state === 'cancelled' ? { finishedAt: new Date(named.updatedAt).toISOString() } : {}),
      };
    }
    if (live !== null) {
      if (this.fill.state !== 'running' || this.fillRunId !== live.runId) {
        this.fillRunId = live.runId;
        this.fill = { state: 'running', runPhase: runPhaseOf(live.state), runId: live.runId, startedAt: new Date(live.createdAt).toISOString(), commit: 0, commits: 0, gaps: 0 };
      } else if (this.fill.runPhase !== runPhaseOf(live.state)) {
        this.fill = { ...this.fill, runPhase: runPhaseOf(live.state) };
      }
      return;
    }
    // A run may finish between polls. Adopt its published end, not a terminal row whose store work is still settling.
    if (named !== null && namedEnd !== null && named.runId !== this.fillRunId) {
      this.fillRunId = named.runId;
      this.fill = { state: 'running', runPhase: runPhaseOf(named.state), runId: named.runId, startedAt: new Date(named.createdAt).toISOString(), commit: 0, commits: 0, gaps: 0 };
    }
    if (this.fill.state === 'running' && this.fillRunId !== undefined) {
      // The end of the run is the row the process that ran it writes after the store is finished (madarch-8bdc.9): the
      // run row's terminal state alone is not the store's publication, because the pins a page reads land after it. A run
      // the process has not ended here yet keeps this answer `running`.
      const end = namedEnd ?? memo.ends.get(this.fillRunId) ?? null;
      if (end === null) return;
      if (!restoring) {
        await this.published(undefined).catch(() => undefined);
        // The answer that reads the settled run warms the worker and the repository aggregates (madarch-64o5.3).
        await this.warmReader().catch(() => undefined);
      }
      this.changedLoaded = false;
      const unread = end.unread === undefined ? await this.unreadOf() : [...end.unread];
      const finishedAt = (this.options.now?.() ?? new Date()).toISOString();
      this.fill = end.state === 'succeeded'
        ? {
          state: 'done', runPhase: 'succeeded', startedAt: this.fill.startedAt, finishedAt, gaps: 0,
          changed: this.lastChangedPages() ?? [], ...(unread.length === 0 ? {} : { unread }),
        }
        : { state: end.state === 'cancelled' ? 'stopped' : 'failed', runPhase: end.state === 'completed_partial' ? 'partial' : end.state === 'cancelled' ? 'stopped' : 'failed', startedAt: this.fill.startedAt, finishedAt, message: end.message ?? `the fill ended ${end.state}`, code: 'fill' };
      if (!restoring) this.notifyRun();
    }
  }

  /**
   * The run a product's store names as its fill: the chain's active run, or the newest row when the chain follows none —
   * the rule `/api/status` answers by. The run page asks the same question of the same store, so the one live trace index
   * this process holds beside a running fill is that run's, whichever of the two pages asks first (ALX-2160).
   */
  private async storeRunOf(owner: DatabaseOwner, product: string, memo?: KnowledgeProduct['fillStateMemo']): Promise<RunRecord | null> {
    if (memo !== undefined) return storeFillRunOf(memo.snapshot);
    return await readStoreFillRun(owner, product).catch(() => null);
  }

  /**
   * The persisted run is authoritative; its trace only supplies metrics. `traces: false` answers a listing, which names
   * every run of a history and reads none of their trace files (ALX-2160): the detailed summary stays on the run's own
   * page, and the one live index this process holds beside a running fill stays that run's. A caller that has read the
   * run's record, or the store's named run, hands both in: the projection then reads no run's record a second time.
   */
  private async runViewOf(runId?: string, current?: KnowledgeProduct['fillStateMemo'], options: { readonly traces?: boolean; readonly record?: RunRecord | null; readonly storeRun?: RunRecord | null; readonly usage?: AgentUsageReport; readonly configuration?: Awaited<ReturnType<typeof readRunConfiguration>>; readonly onTraceState?: (state: { readonly sealed: boolean }) => void } = {}): Promise<FillRunView | null> {
    if (!existsSync(storeDatabasePath(this.storeFolder()))) return null;
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const publication = manifestPublicationState(this.folder);
    const preparing = publication !== undefined && publication.status !== 'published';
    const owner = preparing ? await this.openStore(true) : await this.openStore();
    if (owner === null) return null;
    const memo = runId === undefined ? current ?? await this.productFillState(owner, product.name) : undefined;
    const record = options.record ?? (runId === undefined ? memo!.snapshot.runs[0] ?? null : await readRun(owner, runId));
    if (record === null || record.product !== product.name) return null;
    const configuration = options.configuration !== undefined ? options.configuration : memo === undefined ? await readRunConfiguration(owner, record.runId) : memo.configuration;
    const usage = options.usage ?? (memo === undefined
      ? await readRunObservedUsage(owner, record.runId).then(usageReportOf).catch(() => undefined)
      : memo.usage);
    let run: TraceRunSummaryValue | undefined;
    if (options.traces !== false) {
      const storeRun = options.storeRun === undefined ? await this.storeRunOf(owner, product.name, memo) : options.storeRun;
      const hot = !this.closed && !this.resetting && record.state !== 'paused' && !FINAL_RUN_STATES.includes(record.state)
        && storeRun?.runId === record.runId;
      let traceSealed = true;
      try {
        run = await readTraceRunSummary({ store: this.storeFolder(), runId: record.runId, live: hot }, KnowledgeProduct.traceReader);
        traceSealed = run.sealed === true;
      } catch (error) {
        if (error instanceof TraceChangedError) traceSealed = false;
        else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      options.onTraceState?.({ sealed: traceSealed });
    }
    return this.runSummaryOf(record, configuration, usage, run);
  }

  private runSummaryOf(record: RunRecord, configuration: Awaited<ReturnType<typeof readRunConfiguration>>, usage?: AgentUsageReport | null, run?: TraceRunSummaryValue): FillRunView {
    const tokenCap = record.admission?.settings.tokenCap ?? configuration?.snapshot.press?.tokenCap;
    return {
      runId: record.runId,
      state: record.state,
      ...(tokenCap === undefined ? {} : { tokenCap }),
      ...(configuration === null ? {} : { selection: configuration.snapshot.targets ?? null }),
      startedAt: new Date(record.createdAt).toISOString(),
      ...(['succeeded', 'completed_partial', 'cancelled', 'blocked', 'failed'].includes(record.state) ? { finishedAt: new Date(record.updatedAt).toISOString() } : {}),
      wallMs: run?.report.wallMs ?? record.updatedAt - record.createdAt,
      spans: run?.report.spanCount ?? 0,
      slowest: run?.report.names.slice(0, 5).map((name) => ({ name: name.name, count: name.count, selfMs: name.selfMs })) ?? [],
      steps: run?.steps.map((step) => ({
        step: step.step, wallMs: step.wallMs, peakRssBytes: step.peakRssBytes, startRssBytes: step.startRssBytes,
        slowest: step.slowest,
      })) ?? [],
      agentUsage: usage ?? usageReportOf(noRunUsage(record.runId)),
    };
  }

  async fillRunStatus(runId: string) {
    const owner = await this.open(true);
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    return readRunStatus(owner, product.name, runId);
  }

  async fillRunStepChanges(runId: string, step: string, cursor?: string, limit?: number) {
    const owner = await this.open(true);
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    return owner.transaction('snapshot', async tx => {
      const snapshot: Pick<DatabaseOwner, 'transaction'> = { transaction: async (_kind, work) => await work(tx) };
      const run = await readRun(snapshot, runId);
      if (run === null || run.product !== product.name) return null;
      const saved = run.admission?.steps ?? (await readRunConfiguration(snapshot, runId))?.snapshot.stepPlan ?? [];
      return readFillRunStepChanges(snapshot, run, step, saved, cursor, limit);
    });
  }

  /**
   * Canonical history, never inferred from trace size or local status. The listing names each run's durable state, its
   * groups and its counts from the graph alone. A named run also reads its trace, journal and unit details.
   */
  async fillRuns(runId?: string) {
    const owner: DatabaseOwner = await this.open(true);
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    if (runId === undefined) {
      const entries = await this.fillRunList(owner, product.name);
      const now = (this.options.now?.() ?? new Date()).getTime();
      return entries.map(project => project(now));
    }
    const now = (this.options.now?.() ?? new Date()).getTime();
    const detail = await this.fillRunDetail(owner, product, runId, now);
    return detail === null ? [] : [detail];
  }

  private readRunTraceFiles(runId: string) {
    const shown = engineDisplay(this.options.productFolder);
    const traces = join(this.storeFolder(), 'traces');
    const agentExchanges = readRunAgentExchanges(traces, runId).units.map(exchange =>
      exchange.failure === null ? exchange : { ...exchange, failure: shown(exchange.failure) });
    // The commands the run's attempts refused, as the phase record kept them (ALX-3711): the phase, the command, the
    // machine code and the path a reader acts on. The standard input stays beside the trace, where a replay reads it.
    const agentRefusals = new AgentRefusals(agentFailureFolder(traces, runId)).read().failures.map(failure => ({
      at: failure.at, phase: failure.phase, command: failure.command, argv: failure.argv ?? [], status: failure.status,
      ...(failure.generation === undefined ? {} : { generation: failure.generation }),
      ...(failure.attempt === undefined ? {} : { attempt: failure.attempt }),
      ...(failure.error === undefined ? {} : { error: failure.error }),
    }));
    return { agentExchanges, agentRefusals };
  }

  private async readFillRunDetailRecord(
    runId: string,
    manifest: Awaited<ReturnType<KnowledgeProduct['manifestRead']>>,
    run: RunRecord,
    summary: FillRunView,
    configuration: Awaited<ReturnType<typeof readRunConfiguration>>,
    pluginExecutors: ReadonlyMap<string, 'agent' | 'plugin'> | undefined,
    end: Awaited<ReturnType<typeof readFillEnd>>,
    database: Pick<DatabaseOwner, 'location' | 'transaction'>,
    previousStepHistory?: { readonly stamp: string; readonly changes: readonly RunStepChange[] },
    onStepHistory?: (history: StepChangeHistory) => void,
  ) {
    const question = manifest.present ? questionProjection(manifest.manifest) : undefined;
    const contract = manifest.present ? graphContractOf(manifest.manifest) : undefined;
    const detail = (await readFillRunDetail(database, runId, {
      now: (this.options.now?.() ?? new Date()).getTime(), summary, detail: true, record: run, product: this.options.productFolder,
      stepPlan: configuration?.snapshot.stepPlan,
      executionModel: configuration?.snapshot.press?.model,
      ...(question === undefined ? {} : { question }),
      ...(contract === undefined ? {} : { contract }),
      ...(pluginExecutors === undefined ? {} : { pluginExecutors }),
      ...(previousStepHistory === undefined ? {} : { previousStepHistory }),
      ...(onStepHistory === undefined ? {} : { onStepHistory }),
    }))!;
    const shown = engineDisplay(this.options.productFolder);
    return { ...detail, ...(end?.message === undefined ? {} : { message: shown(end.message) }) };
  }

  private async fillRunDetail(owner: DatabaseOwner, product: { readonly name: string; readonly folder: string }, runId: string, now: number) {
    const stamp = await readStoreStamp(owner);
    const cache = (this.fillRunDetailMemo ??= new Map());
    const cached = cache.get(runId);
    const project = async (snapshot: NonNullable<Awaited<NonNullable<typeof cached>['pending']>>) => {
      if (snapshot.sealedView !== undefined) return snapshot.sealedView;
      const { run, storeRun, usage, configuration, base } = snapshot;
      let traceSealed = true;
      const summary = (await this.runViewOf(runId, undefined, {
        record: run, storeRun, usage, configuration,
        onTraceState: state => { traceSealed = state.sealed; },
      }))!;
      const traceFiles = this.readRunTraceFiles(runId);
      if (base.final) {
        const view = { ...base, summary, ...traceFiles, traceSealed };
        if (traceSealed) snapshot.sealedView = { ...view, traceSealed: true };
        return view;
      }
      if (run.state === 'paused') return { ...base, summary, ...traceFiles, traceSealed };
      const completed = 'units' in base ? base.units.filter((unit: { readonly status: string }) => unit.status === 'published').length : 0;
      const totalUnits = 'units' in base ? base.units.length : base.totalUnits;
      const elapsedMs = Math.max(0, now - run.createdAt);
      const remainingMs = run.state === 'running' && run.context.planningClosed && completed > 0 && completed < totalUnits
        ? Math.round(elapsedMs * (totalUnits - completed) / completed) : null;
      return { ...base, summary, ...traceFiles, traceSealed, elapsedMs, remainingMs };
    };
    if (cached?.owner === owner && cached.product === product.name && stampAtLeast(cached.stamp, stamp)) {
      const hit = await cached.pending;
      if (hit === null || stampAtLeast(hit.stamp, stamp)) {
        return hit === null ? null : await project(hit);
      }
    }
    const historyCache = (this.fillRunStepHistoryMemo ??= new Map());
    const prevHistory = historyCache.get(runId);
    const reusableHistory = prevHistory?.owner === owner && prevHistory.product === product.name && prevHistory.stamp !== '-'
      ? { stamp: prevHistory.stamp, changes: prevHistory.changes }
      : undefined;
    const pending = (async () => {
      const manifest = await this.manifestRead(product.folder);
      let latestStepHistory: StepChangeHistory | undefined;
      const snapshotData = await owner.transaction('snapshot', async tx => {
        const database: Pick<DatabaseOwner, 'location' | 'transaction'> = {
          location: owner.location, transaction: async (_kind, work) => await work(tx),
        };
        const readStamp = await readStoreStamp(database);
        const run = await readRun(database, runId);
        if (run === null || run.product !== product.name) return { found: false as const, readStamp };
        const storeRun = await readStoreFillRun(database, product.name).catch(() => null);
        const usage = usageReportOf(await readRunObservedUsage(database, runId));
        const configuration = await readRunConfiguration(database, runId);
        const admittedManifest = run.admission?.manifestPoint === undefined ? undefined : await readPublishedManifest(database, run.admission.manifestPoint);
        const pluginExecutors = admittedManifest === undefined
          ? configuration?.snapshot.pluginExecutors === undefined ? undefined : new Map(Object.entries(configuration.snapshot.pluginExecutors))
          : new Map([...(admittedManifest.plugins?.values() ?? [])].flatMap(plugin => plugin.declaration === undefined ? [] : [[
            plugin.declaration.name, plugin.declaration.agent === undefined ? 'plugin' as const : 'agent' as const,
          ] as const]));
        const end = run.state === 'failed' ? await readFillEnd(database, runId) : null;
        const baseSummary = this.runSummaryOf(run, configuration, usage);
        const base = await this.readFillRunDetailRecord(
          runId, manifest, run, baseSummary, configuration, pluginExecutors, end, database,
          reusableHistory !== undefined && stampAtLeast(readStamp, reusableHistory.stamp) ? reusableHistory : undefined,
          history => { latestStepHistory = history; },
        );
        return { found: true as const, readStamp, run, storeRun, usage, configuration, base };
      });
      if (!snapshotData.found) return null;
      const { readStamp, run, storeRun, usage, configuration, base } = snapshotData;
      if (latestStepHistory !== undefined && readStamp !== '-') {
        const heldHistory = historyCache.get(runId);
        if (heldHistory === undefined || heldHistory.owner !== owner || heldHistory.product !== product.name || stampAtLeast(readStamp, heldHistory.stamp)) {
          if (historyCache.size >= 4 && !historyCache.has(runId)) {
            const oldest = historyCache.keys().next().value;
            if (oldest !== undefined) historyCache.delete(oldest);
          }
          historyCache.set(runId, { owner, product: product.name, stamp: readStamp, changes: latestStepHistory.changes });
        }
      }
      return { stamp: readStamp, run, storeRun, usage, configuration, base };
    })();
    const memo = { owner, product: product.name, stamp, pending };
    const existing = cache.get(runId);
    if (existing === undefined || existing.owner !== owner || existing.product !== product.name || !stampAtLeast(existing.stamp, stamp)) {
      if (cache.size >= 4 && !cache.has(runId)) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(runId, memo);
    }
    try {
      const result = await pending;
      if (result !== null && stampAtLeast(result.stamp, memo.stamp)) memo.stamp = result.stamp;
      return result === null ? null : await project(result);
    } catch (error) {
      if (cache.get(runId) === memo) cache.delete(runId);
      throw error;
    }
  }

  private async fillRunList(owner: DatabaseOwner, product: string) {
    const stamp = await readStoreStamp(owner);
    const cached = this.fillRunListMemo;
    if (cached?.owner === owner && cached.product === product && stampAtLeast(cached.stamp, stamp)) {
      const hit = await cached.pending;
      if (stampAtLeast(hit.stamp, stamp)) return hit.entries;
    }
    const pending = owner.transaction('snapshot', async tx => {
      const database: Pick<DatabaseOwner, 'location' | 'transaction'> = {
        location: owner.location, transaction: async (_kind, work) => await work(tx),
      };
      const readStamp = await readStoreStamp(database);
      const records = (await readRuns(database, product)).filter(run => run.product === product);
      const usages = await readRunObservedUsages(database, records.map(run => run.runId));
      const entries: Awaited<ReturnType<typeof prepareFillRunListEntry>>[] = [];
      for (const run of records) {
        const configuration = await readRunConfiguration(database, run.runId);
        const usage = usageReportOf(usages.get(run.runId) ?? noRunUsage(run.runId));
        entries.push(await prepareFillRunListEntry(database, run, this.runSummaryOf(run, configuration, usage)));
      }
      return { stamp: readStamp, entries };
    });
    const memo = { owner, product, stamp, pending };
    const existing = this.fillRunListMemo;
    if (existing === undefined || existing.owner !== owner || existing.product !== product || !stampAtLeast(existing.stamp, stamp)) {
      this.fillRunListMemo = memo;
    }
    try {
      const result = await pending;
      if (stampAtLeast(result.stamp, memo.stamp)) memo.stamp = result.stamp;
      return result.entries;
    } catch (error) {
      if (this.fillRunListMemo === memo) this.fillRunListMemo = undefined;
      throw error;
    }
  }

  /**
   * One page of every log madarch keeps for this product (madarch-64o5.88): the server's records under the knowledge
   * root, this product's fills, plugins, agent units and store, and the spans of its runs. The read opens no database
   * and reads no product file: it is the machine's evidence, filtered and paged.
   */
  logs(query: LogQuery): LogPage & { readonly runs: readonly string[]; readonly sources: readonly string[]; readonly levels: readonly string[] } {
    return logsAnswer({ store: this.storeFolder(), knowledgeRoot: this.options.storeRoot, product: this.options.productFolder }, query);
  }

  /** A scoped control never targets mutable latest-run fields. */
  async controlFillRun(runId: string, action: 'pause' | 'stop') {
    if (action === 'stop' && this.fillRun?.runId === runId) return await this.stopInlineRun(this.fillRun);
    const owner: DatabaseOwner = await this.open();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const run = await readRun(owner, runId);
    if (run === null || run.product !== product.name) return { ok: false as const, status: 404, message: `${here()}: this product holds no run ${JSON.stringify(runId)}` };
    if (!(action === 'pause' ? ['running'] : STOPPABLE_RUN_STATES).includes(run.state)) return { ok: false as const, status: 409, message: `${here()}: run ${runId} is ${run.state} and cannot ${action}` };
    if (action === 'pause') {
      // The run's own state is the control (decision 0039, item 12): the fill reads it before every step it takes, in
      // this process or another. The state is read again under the write lock, so a run that ended since the read above
      // takes no control and the press says so instead of writing to a run nobody holds any more.
      const asked = await askRunControl(await this.fillDatabase(owner), { runId, action, at: Date.now(), whileStates: ['running'] });
      if (!asked) return { ok: false as const, status: 409, message: `${here()}: run ${runId} is already stopping or no longer running and cannot pause` };
      return { ok: true as const, runId };
    }
    const ownership = await openRunOwnership(owner, product.folder);
    const cause = 'stopped from the fill run page';
    try {
      // The store is opened once for both halves of the press: the question and the cancellation it decides read the same
      // database, so a stop costs one domain read instead of two (ALX-2172).
      const database = await this.fillDatabase(owner);
      const decided = await askRunStop(database, {
        runId, at: Date.now(), whileStates: STOPPABLE_RUN_STATES, cause, orphanAfterMs: RUN_ORPHAN_AFTER_MS,
        ...(ownership === null ? {} : { queueState: (tx, unitIds) => this.options.directFillRunId?.(product.folder) === runId
          ? Promise.resolve('unfinished' as const) : ownership.stateIn(tx, runId, unitIds) }),
      });
      if (decided === null) return { ok: false as const, status: 409, message: `${here()}: run ${runId} ended before the stop was recorded and cannot stop` };
      if (decided === 'cancel' || decided === 'cancel-paused') {
        if (ownership === null && decided === 'cancel') return { ok: false as const, status: 503, message: `${here()}: the fill queue could not be checked; try again` };
        let queueUnavailable = false;
        let finalState: RunState;
        try {
          finalState = await this.cancelStoredRun(owner, database, product.name, runId, cause, ownership === null || decided === 'cancel-paused' ? undefined : async tx => {
            if (this.options.directFillRunId?.(product.folder) === runId) return false;
            const units = await readRunUnitsIn(tx, runId);
            try { return (await ownership.stateIn(tx, runId, units.filter(unit => !isFinalUnitState(unit.state)).map(unit => unit.unitId))) !== 'unfinished'; }
            catch (error) { queueUnavailable = true; throw error; }
          });
        } catch (error) {
          if (!queueUnavailable) throw error;
          return { ok: false as const, status: 503, message: `${here()}: the fill queue could not be checked; try again` };
        }
        if (!isFinalRunState(finalState)) return { ok: false as const, status: 409, message: `${here()}: run ${runId} could not be stopped and still stands ${finalState}` };
      }
      if (decided === 'unavailable') return { ok: false as const, status: 503, message: `${here()}: stop was recorded, but the fill queue could not be checked; try again` };
      return { ok: true as const, runId };
    } finally {
      await ownership?.close();
    }
  }

  /**
   * A person's «Add budget and continue» (owner's decision, 2026-11-30): the same paused run continues under a spend bound
   * that stands strictly above what the store observes, and a fill process carries it on — the store's own queue is the
   * only channel between this page and the process that fills (decision 0027). A duplicate click, and a click whose
   * revision the record already applied, adds nothing and answers with the bound the run holds.
   */
  async resumeFillRun(runId: string, options: { readonly addTokens: number; readonly revision?: number }) {
    if (!Number.isInteger(options.addTokens) || options.addTokens < 1) return { ok: false as const, status: 400, message: `${here()}: "addTokens" is a whole number of tokens of 1 or more` };
    const owner: DatabaseOwner = await this.open();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const run = await readRun(owner, runId);
    if (run === null || run.product !== product.name) return { ok: false as const, status: 404, message: `${here()}: this product holds no run ${JSON.stringify(runId)}` };
    const database = await this.fillDatabase(owner);
    const setting = await readRunPauseSetting(database, runId);
    if (run.state !== 'paused') {
      const alreadyApplied = setting.resumeRevision !== null && (options.revision === undefined || setting.resumeRevision >= options.revision);
      if (alreadyApplied) return { ok: true as const, runId, applied: false, afterTokens: setting.afterTokens };
      return { ok: false as const, status: 409, message: `${here()}: run ${runId} stands ${run.state} and cannot resume${setting.resumeRevision === null ? '' : `: the resume at revision ${String(setting.resumeRevision)} already applies`}` };
    }
    // A click made against an earlier pause is stale: the record already applied a resume for that revision or a later
    // one, and a delayed duplicate of it must never raise this pause's bound and continue the run by itself (review
    // ALX-2214). The same check stands again under the run's own write lock when the job is applied.
    if (options.revision !== undefined && setting.resumeRevision !== null && options.revision <= setting.resumeRevision) {
      return { ok: false as const, status: 409, message: `${here()}: the click at revision ${String(options.revision)} is stale — the run's resume at revision ${String(setting.resumeRevision)} already applies, and this pause is not the one it was made against` };
    }
    const observed = reportedNewTokens((await readRunObservedUsage(owner, runId)).rows);
    // A spend the agent never reported is unknown, never a zero one: no added budget can be shown to stand above it.
    if (!observed.reported) return { ok: false as const, status: 409, message: `${here()}: the run's observed spend is unknown — its agent reported no usage — so no new bound can stand above it` };
    const next = (setting.afterTokens ?? 0) + options.addTokens;
    const spent = observed.tokens;
    if (next <= spent) return { ok: false as const, status: 409, message: `${here()}: the new pause bound ${String(next)} does not stand above the run's ${String(spent)} confirmed new tokens: add more than ${String(spent - (setting.afterTokens ?? 0))} tokens` };
    try {
      this.fillQueue ??= await openFillRunQueue(owner);
    } catch (error) {
      return { ok: false as const, status: 409, message: `${here()}: the product's fill queue could not be opened: ${error instanceof Error ? error.message : String(error)}` };
    }
    // The resume continues the run it continues (review ALX-2214): the scope the run was planned with and the press it
    // was asked with — agent, model, reasoning, language and explicit cap — are read from the run's own recorded
    // configuration, never from the product's current settings. A run whose configuration was never recorded keeps the
    // product's settings, as it did before.
    const configuration = await readRunConfiguration(owner, runId).catch(() => null);
    const press = configuration?.snapshot.press;
    const job = {
      product: product.folder, store: this.storeFolder(), runId,
      ...(run.admission === undefined ? {} : { confirmed: true as const }),
      ...(configuration?.snapshot.targets === undefined ? {} : { targets: configuration.snapshot.targets }),
      ...(press?.agent === undefined ? {} : { agent: press.agent }),
      ...(press?.model === undefined ? {} : { model: press.model }),
      ...(press?.reasoning === undefined ? {} : { reasoning: press.reasoning }),
      ...(press?.language === undefined ? {} : { language: press.language }),
      ...(press?.tokenCap === undefined ? {} : { tokenCap: press.tokenCap }),
      resume: { addTokens: options.addTokens, ...(options.revision === undefined ? {} : { revision: options.revision }) },
    };
    let asked = await enqueueFillRun(this.fillQueue, job);
    if (!asked.created) {
      // A job the queue still holds is the attempt that paused the run, settling: the sweep hands it on, and this press
      // waits behind it rather than opening a second one (ALX-2024).
      await this.fillQueue.recover(FILL_RUN_QUEUE).catch(() => undefined);
      asked = await enqueueFillRun(this.fillQueue, job);
    }
    if (!asked.created) return { ok: false as const, status: 409, message: `${here()}: the product's fill still holds its job of the pause; press again when it has settled` };
    return { ok: true as const, runId, applied: true, afterTokens: next };
  }

  /**
   * A person's «Finish with what I have» (owner's decision, 2026-11-30): the same paused run ends as partial, its published
   * facts kept and never swept, no prompt asked on its behalf, and the scope it did not cover reported instead of claimed.
   */
  async finishFillRunPartial(runId: string) {
    const owner: DatabaseOwner = await this.open();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const run = await readRun(owner, runId);
    if (run === null || run.product !== product.name) return { ok: false as const, status: 404, message: `${here()}: this product holds no run ${JSON.stringify(runId)}` };
    if (run.state === 'completed_partial') {
      // A press that ends a run already ended with what it had still finishes what the first press may have been cut
      // before: the units it never skipped and the end it never wrote (review ALX-2214). Nothing it published moves.
      const database = await this.fillDatabase(owner);
      const again = await finishRunPartial(this.controlContext(owner, database, product.name), { runId });
      await writeFillEndIfAbsent(database, { runId, state: 'completed_partial', message: 'the run ended with what it had published: the rest of its plan is left uncovered' });
      return { ok: true as const, runId, state: 'completed_partial' as const, skipped: again.skipped };
    }
    if (run.state !== 'paused') return { ok: false as const, status: 409, message: `${here()}: run ${runId} stands ${run.state}, and only a paused run ends with what it has` };
    const database = await this.fillDatabase(owner);
    const outcome = await finishRunPartial(this.controlContext(owner, database, product.name), { runId });
    if (outcome.outcome !== 'completed-partial') return { ok: false as const, status: 409, message: `${here()}: ${outcome.refusal?.reason ?? 'the run could not end with what it had'}` };
    const written = await writeFillEndIfPausedOrAbsent(database, { runId, state: 'completed_partial', message: 'the run ended with what it had published: the rest of its plan is left uncovered' });
    if (!written) {
      const end = await readFillEnd(owner, runId);
      if (end === null || end.state === 'paused') return { ok: false as const, status: 409, message: `${here()}: the run's end was written by another attempt first` };
    }
    return { ok: true as const, runId, state: 'completed_partial' as const, skipped: outcome.skipped };
  }

  /** The store-only control a page's own press takes, with no orchestrator of its own (a run no process drives). */
  private controlContext(owner: DatabaseOwner, database: FillStateDatabase, product: string): import('../fill/orchestrator.js').RunControlContext {
    return { database, product, clock: Date.now, authority: new Map(), sink: undefined, operations: { setRunState: async (id, state, tx) => await setProductOperationRunState(owner, database.graphContract, id, state, tx) } };
  }

  /**
   * Ends one run in the store that no worker will carry on, and writes the end its press waits on: the same cancellation a
   * paused run takes (ALX-2172). Only a run the machine took to `cancelled` is given an end, and an end another caller
   * already wrote is never replaced — the intermediate `paused` record of the pause it ends is the one that may be.
   */
  private async cancelStoredRun(owner: DatabaseOwner, database: FillStateDatabase, product: string, runId: string, cause: string, eligible?: import('../fill/orchestrator.js').RunControlEligibility): Promise<RunState> {
    const outcome = await cancelRun(this.controlContext(owner, database, product), { runId, cause, eligible });
    if (outcome.run.state === 'cancelled') await writeCancelledEndIfUnfinished(database, { runId, state: 'cancelled', message: 'the run was stopped' });
    return outcome.run.state;
  }

  /** The newest run of the store's trace, or the named one. */
  async runView(runId?: string): Promise<FillRunView | null> {
    return this.runViewOf(runId);
  }

  /** One reader-visible file, using published evidence before Git and never the working copy. */
  async fileText(repository: string | null, path: string, options: { readonly from?: number; readonly to?: number; readonly fromColumn?: number; readonly blob?: string } = {}): Promise<{ readonly text: string; readonly lines: number; readonly bytes: number; readonly binary: boolean; readonly blob: string; readonly from: number; readonly repository: string; readonly path: string; readonly language?: string; readonly complete: boolean; readonly next: { readonly line: number; readonly column: number } | null; readonly moved?: boolean; readonly commit: string | null } | undefined> {
    const owner = await this.open();
    await this.followStoreFill();
    // Repository admission, visibility and the blob lookup use one published snapshot.
    const selected = await owner.transaction('snapshot', async tx => {
      const published = await readPublishedManifestWithRevision(tx, {}, this.publishedManifests);
      const product = published?.manifest.productIdentity;
      if (published === undefined || product === undefined) return undefined;
      const { manifest } = published;
      const own = productRepositoryId(product);
      const named = repository ?? own;
      if (named !== own && !product.repos.some(repo => repo.name === named)) return undefined;
      const roles = resolveFileText(manifest);
      if (!visibleSourcePath(path, roles.exclusions)) return undefined;
      if (named === own) {
        const stored = await publishedSourceText(tx, manifest, path);
        return { product, named, roles, stored, graphBlob: undefined };
      }
      const context = new ReadContext(tx, manifest, publishedManifestOf(manifest), product.folder, undefined, '', templatesOf([], new Map()), [], new Map(), [], undefined, undefined, { validAt: this.validAt() });
      const result = await context.fileBlob(named, path);
      return { product, named, roles, stored: undefined, graphBlob: result === null ? null : result.blob };
    });
    if (selected === undefined) return undefined;
    const { product, named, roles, stored, graphBlob } = selected;
    if (stored !== undefined) return { ...sourceTextOf(stored, options), repository: named, path, commit: null };
    if (graphBlob === null) return undefined;
    const held = graphBlob === undefined ? await (await this.pinnedSources(product))(named, path, roles.exclusions) : undefined;
    const blob = graphBlob ?? held?.blob;
    if (blob === undefined) return undefined;
    const commit = held?.reader.commit ?? this.pins.get(named)?.commit ?? null;
    const pin = held?.pin ?? { id: named, root: join(product.folder, 'repos', named) };
    const range = sourceRange(blob, options);
    const result = await this.readPinnedBlob(pin, blob, range);
    return { ...result, blob, from: range.from, repository: named, path, commit, ...(range.moved ? { moved: true } : {}) };
  }

  /** The store's read queue, closed with the product. */
  private async fileTextQueue(): Promise<Awaited<ReturnType<typeof openFillRunQueue>>> {
    this.fillQueue ??= await openFillRunQueue(await this.open());
    await declareFileTextQueue(this.fillQueue);
    return this.fillQueue;
  }

  async source(repo: string | null, path: string): Promise<SourceRead | undefined> {
    const held = await this.fileText(repo, path);
    return held === undefined ? undefined : { text: held.text, commit: held.commit };
  }

  private async evidenceAt(path: string, address?: GraphEvidenceAddress): Promise<GraphEvidenceContent | undefined> {
    const held = await this.fileText(address?.repository ?? null, path);
    if (held === undefined || held.binary || !held.complete || (address?.blob !== undefined && held.blob !== address.blob)) return undefined;
    const commit = address?.commit ?? held.commit;
    return { text: held.text, repository: held.repository, ...(commit === null ? {} : { commit }) };
  }

  async problems(signal?: AbortSignal, countOnly = false): Promise<ProblemListing> {
    return await this.problemListing(signal, countOnly);
  }

  /** Lightweight exact summary for menu, overview and the Problems page (no problems[] array). */
  async problemsSummary(signal?: AbortSignal): Promise<ProblemSummary> {
    const started = performance.now();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const file = join(product.folder, KINDS_FILE);
    const read = await this.manifestRead(product.folder);
    if (!read.present) {
      return {
        revision: 'no-manifest',
        categories: [],
        sections: { code: 0, documents: 0, wiki: 0 },
        open: 0,
        closed: 0,
        dismissed: 0,
        notes: [{ message: `the product has no ${file} in the graph yet: start a fill to read the product repository` }],
      };
    }
    const owner: DatabaseOwner = await this.open();
    try {
      const entry = await this.problemsSummaryFor({ manifest: read.manifest, owner, key: await this.problemsKey(undefined, owner), started }, signal);
      return entry.summary;
    } catch (error) {
      if (signal?.aborted === true || !isReadBound(error)) throw error;
      throw new LoopRefusal(504, `the problems did not finish within ${String(this.readDeadlineMs)} ms; open the page again to read them`);
    }
  }

  /** One deterministic page of an open group, with task linking only for the returned slice. */
  async problemsGroupPage(
    query: {
      readonly rule: string;
      readonly offset: number;
      readonly limit: number;
      readonly section?: ProblemSection;
      readonly kind?: 'unavailable' | 'stale';
    },
    signal?: AbortSignal,
  ): Promise<ProblemGroupPage> {
    const started = performance.now();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const read = await this.manifestRead(product.folder);
    if (!read.present) {
      return { revision: 'no-manifest', rule: query.rule, section: query.section ?? null, total: 0, offset: query.offset, limit: query.limit, hasMore: false, problems: [] };
    }
    const owner: DatabaseOwner = await this.open();
    const key = await this.problemsKey(undefined, owner);
    try {
      if (query.rule === 'evidence-applicability') {
        if (query.section !== undefined && query.section !== 'wiki') {
          return { revision: key, rule: query.rule, section: query.section, total: 0, offset: query.offset, limit: query.limit, hasMore: false, problems: [] };
        }
        return await this.evidenceGroupPageFor({ manifest: read.manifest, owner, key, started }, query, signal);
      }
      const entry = await this.problemsSummaryFor({ manifest: read.manifest, owner, key, started }, signal);
      const filtered = entry.otherProblems.filter((problem) => !problem.closed && problem.rule === query.rule && (query.section === undefined || problem.section === query.section));
      const slice = filtered.slice(query.offset, query.offset + query.limit);
      let problems: readonly Problem[] = slice;
      if (slice.length > 0) {
        const budget = this.problemReadBudget(started);
        const bound = boundedReadOwner(owner, { deadlineMs: budget, connections: PROBLEMS_CONNECTIONS, share: this.problemsConnections, signal });
        try {
          const kinds = graphKindsOf(read.manifest);
          const graph = new GraphReader(bound.owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(read.manifest), read.manifest);
          problems = await linkProblemsSlice(slice, graph, read.manifest);
        } finally {
          await bound.close();
        }
      }
      const section = query.section ?? filtered[0]?.section ?? null;
      return {
        revision: entry.summary.revision,
        rule: query.rule,
        section,
        total: filtered.length,
        offset: query.offset,
        limit: query.limit,
        hasMore: query.offset + slice.length < filtered.length,
        problems,
      };
    } catch (error) {
      if (signal?.aborted === true || !isReadBound(error)) throw error;
      throw new LoopRefusal(504, `the problems did not finish within ${String(this.readDeadlineMs)} ms; open the page again to read them`);
    }
  }

  /** Prepare the exact badge for a committed catalogue, alongside other reads. */
  async prepareProblemCount(signal: AbortSignal): Promise<void> {
    if (!existsSync(storeDatabasePath(this.storeFolder()))) return;
    const started = performance.now();
    const owner = await this.open(false, true);
    const manifest = (await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx, {}, this.publishedManifests)))?.manifest;
    if (manifest === undefined) return;
    await this.problemsSummaryFor({ manifest, owner, key: await this.problemsKey(undefined, owner), started }, signal);
  }

  /**
   * The product's sources (the frame's Sources page): the Markdown documents the graph holds, grouped by the repository
   * each was read from, and the repositories themselves. A document is an entity of a kind that declares `markdown`;
   * no kind is named here.
   */
  async sources(): Promise<SourcesListing> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    await this.open();
    const read = await this.manifestRead(product.folder);
    const repositories: SourceRepository[] = [
      { name: null, present: headCommitOf(product.folder) !== undefined, filled: this.pins.size > 0 },
      ...this.repositories(read.present ? read.manifest.productIdentity : undefined).map((repository) => ({ name: repository.name, present: repository.present, filled: this.pins.has(repository.name) })),
    ];
    if (!read.present) {
      return { documents: [], repositories, truncated: [], note: `the product has no ${read.file} in the graph yet: start a fill to read its documents` };
    }
    try {
      const owner: DatabaseOwner = await this.open();
      const kinds = graphKindsOf(read.manifest);
      const graph = new GraphReader(owner, this.validAt, undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(read.manifest));
      return await sourcesListing(read.manifest, graph, repositories);
    } catch (error) {
      return { documents: [], repositories, truncated: [], note: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The listing the dismissal reads: collected once per key, from the graph and the manifest. */
  private async problemListing(signal?: AbortSignal, countOnly = false): Promise<ProblemListing> {
    // The read's whole budget starts here: its manifest, the revision the key names and the store are one read (ALX-2100).
    const started = performance.now();
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const file = join(product.folder, KINDS_FILE);
    // A product the graph holds no kinds manifest of is not judged: the answer says so, rather than a count of a
    // checkout the wiki no longer reads (madarch-hsqs stage C).
    const read = await this.manifestRead(product.folder);
    if (!read.present) return { problems: [], categories: [], sections: { code: 0, documents: 0, wiki: 0 }, open: 0, closed: 0, dismissed: 0, notes: [{ message: `the product has no ${file} in the graph yet: start a fill to read the product repository` }] };
    const owner: DatabaseOwner = await this.open();
    try {
      return await this.problemsFor({ manifest: read.manifest, owner, key: await this.problemsKey(undefined, owner), started }, signal, countOnly);
    } catch (error) {
      // A read its reader left is that reader's own outcome; a read that met its deadline is said as the timeout it is.
      // An empty listing would tell the reader there are no problems, show a `0` count and answer a problem that exists
      // with a false 404 (ALX-2100).
      if (signal?.aborted === true || !isReadBound(error)) throw error;
      throw new LoopRefusal(504, `the problems did not finish within ${String(this.readDeadlineMs)} ms; open the page again to read them`);
    }
  }

  /**
   * What the Problems page reads, as one key: the graph revision (every product file the page reads is the graph's at
   * that revision), the pins it is shown beside, the writer's unplaced plan and the manifest. The revision the change
   * stream moves with is not part of it: a fill that reads a commit moves that revision without changing a problem
   * (madarch-m38l.19). A read of a page never stamps the checkout (madarch-hsqs stage C).
   */
  private async problemsKey(revision?: string, owner?: DatabaseOwner): Promise<string> {
    return `${await this.problemInputsKey(revision, owner)}|${this.storeKey()}`;
  }

  /** What the Problems listing reads besides the store: the graph revision and the writer's plan. */
  private async problemInputsKey(revision?: string, owner?: DatabaseOwner): Promise<string> {
    const plan = this.writer.plan === undefined ? '' : this.writer.plan.unplaced.map((entry) => `${entry.kind}:${entry.slug}`).join(',');
    return `${plan}|${revision ?? await this.graphRevision(owner)}`;
  }

  /** Repository pins beside the graph publication stamp; local reader generations do not change graph facts. */
  private storeKey(): string {
    return [...this.pins.values()].map((pin) => `${pin.name}@${pin.commit}`).join(',');
  }

  /** Collects the listing once per key: a reader that asks while it runs waits for the same collection. */
  private problemsFor(input: ProblemRead, signal: AbortSignal | undefined, countOnly: boolean): Promise<ProblemListing> {
    const { key } = input;
    const mode = countOnly ? 'count' : 'listing';
    const full = this.problemsCache.get('listing');
    if (full?.key === key) return Promise.resolve(full.listing);
    const cached = this.problemsCache.get(mode);
    if (cached?.key === key) return Promise.resolve(cached.listing);
    signal?.throwIfAborted();
    const flight = this.problemsFlight.get(mode);
    if (flight?.key === key && flight.read.acceptsReaders) return flight.read.join(signal);
    return this.startProblems(mode, input).join(signal);
  }

  /**
   * Starts the walk for a key as one shared read (ALX-2100): its readers come and go on their own signals, and the walk
   * ends with the last of them or at the product's deadline, whichever comes first.
   */
  private startProblems(mode: 'count' | 'listing', input: ProblemRead): SharedRead<ProblemListing> {
    const { key } = input;
    const sequence = (this.problemsSequence += 1);
    const read = sharedRead<ProblemListing>(async (leaving) => {
      const base = mode === 'count' ? undefined : await this.problemsFor(input, leaving, true);
      const listing = await this.collectProblems(input, leaving, base);
      leaving.throwIfAborted();
      this.problemReadBudget(input.started);
      if ((this.problemsCache.get(mode)?.sequence ?? 0) < sequence) this.problemsCache.set(mode, { key, sequence, listing });
      return listing;
    });
    const flight = { key, read };
    this.problemsReads.add(read);
    this.problemsFlight.set(mode, flight);
    void read.promise.then(() => undefined, () => undefined).then(() => {
      this.problemsReads.delete(read);
      if (this.problemsFlight.get(mode) === flight) this.problemsFlight.delete(mode);
    });
    return read;
  }

  private problemReadBudget(started: number): number {
    const remaining = Math.floor(this.readDeadlineMs - (performance.now() - started));
    if (remaining < 1) throw new DOMException('the Problems read exhausted its deadline', 'TimeoutError');
    return remaining;
  }

  /**
   * The listing itself, read under a bound (ALX-2081): every statement of it ends at what is left of the product's read
   * deadline from the request's start, and it holds at most `PROBLEMS_CONNECTIONS` of the store's connections — the
   * product's own two, however many listings are walked at once — so a slow problems read cannot starve the pages.
   */
  private async collectProblems({ owner, started, manifest }: ProblemRead, signal: AbortSignal, base?: ProblemListing): Promise<ProblemListing> {
    const kinds = graphKindsOf(manifest);
    const budget = this.problemReadBudget(started);
    const bound = boundedReadOwner(owner, { deadlineMs: budget, connections: PROBLEMS_CONNECTIONS, share: this.problemsConnections, signal });
    try {
      return await this.problemsUnder(bound.owner, manifest, kinds, base);
    } finally {
      // The first failure ends the read, not its other branches: close waits for every one of them (ALX-2100).
      await bound.close();
    }
  }

  /** The listing's own reads, made through an owner that already carries its bound. */
  private async problemsUnder(owner: DatabaseOwner, manifest: KindsManifest, kinds: ReturnType<typeof graphKindsOf>, base?: ProblemListing): Promise<ProblemListing> {
    const graph = new GraphReader(owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(manifest), manifest);
    if (base !== undefined) return await linkProblemTasks(base, graph, manifest);
    const repository = this.singleRepository(manifest);
    const question = questionProjection(manifest);
    const dismissals = await graphProblemDismissals(graph);
    const dismissed = new Set(dismissals.map((item) => item.id));
    // A product with no statement links needs no resolver inputs. Load them on its first link.
    let resolver: Promise<Resolver> | undefined;
    const openResolver = async (): Promise<Resolver> => {
      const [markdownRead, documents] = await allOrFirst([
        graphMarkdownEntities(graph, pageOpinionKinds(manifest, kinds.generated)), documentOpinions(graph, manifest),
      ] as const);
      return new Resolver({ graph, documents, markdown: new Map(markdownRead.entities.map(entity => [entity.id, entity])),
        declared: kind => manifest.kinds.has(kind), repositories: () => [...this.pins.keys()].sort(byCodePoint), locate: () => undefined });
    };
    return await collectProblems({
      productFolder: this.options.productFolder, owner, manifest,
      // The listing reads the same revision every other read does: a fill that lands meanwhile changes the next listing, not this one.
      graph,
      findingKinds: [...manifest.kinds.values()].filter((kind) => kind.findings === true).map((kind) => kind.name).sort(),
      settings: manifest.problems ?? defaultSettings(),
      ...(repository === undefined ? {} : { repository }),
      resolve: async url => (await (resolver ??= openResolver())).resolve(url), findings: manifest.findings,
      ...(this.writer.plan === undefined ? {} : { unplaced: this.writer.plan.unplaced }),
      dismissed,
      // The questions an agent opened and no person answered yet, from the one question projection (ALX-3472): the same
      // ownership and answer field a run's page and a page's journal read.
      ...(question === undefined ? {} : { agentQuestions: await owner.transaction('snapshot', async executor => await readWaitingQuestions(executor, question, { contract: graphContractOf(manifest), limit: WAITING_QUESTIONS_SHOWN })) }),
    });
  }

  private problemsSummaryFor(input: ProblemRead, signal: AbortSignal | undefined): Promise<{ summary: ProblemSummary; otherProblems: readonly Problem[]; dismissed: ReadonlySet<string> }> {
    const { key } = input;
    if (this.problemsSummaryCache?.key === key) {
      return Promise.resolve({ summary: this.problemsSummaryCache.summary, otherProblems: this.problemsSummaryCache.otherProblems, dismissed: this.problemsSummaryCache.dismissed });
    }
    signal?.throwIfAborted();
    const flight = this.problemsSummaryFlight;
    if (flight?.key === key && flight.read.acceptsReaders) return flight.read.join(signal);
    const sequence = (this.problemsSequence += 1);
    const read = sharedRead<{ summary: ProblemSummary; otherProblems: readonly Problem[]; dismissed: ReadonlySet<string> }>(async (leaving) => {
      const budget = this.problemReadBudget(input.started);
      const bound = boundedReadOwner(input.owner, { deadlineMs: budget, connections: PROBLEMS_CONNECTIONS, share: this.problemsConnections, signal: leaving });
      try {
        const kinds = graphKindsOf(input.manifest);
        const graph = new GraphReader(bound.owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(input.manifest), input.manifest);
        const repository = this.singleRepository(input.manifest);
        const question = questionProjection(input.manifest);
        const dismissals = await graphProblemDismissals(graph);
        const dismissed = new Set(dismissals.map((item) => item.id));
        let resolver: Promise<Resolver> | undefined;
        const openResolver = async (): Promise<Resolver> => {
          const [markdownRead, documents] = await allOrFirst([
            graphMarkdownEntities(graph, pageOpinionKinds(input.manifest, kinds.generated)), documentOpinions(graph, input.manifest),
          ] as const);
          return new Resolver({ graph, documents, markdown: new Map(markdownRead.entities.map(entity => [entity.id, entity])),
            declared: kind => input.manifest.kinds.has(kind), repositories: () => [...this.pins.keys()].sort(byCodePoint), locate: () => undefined });
        };
        const collected = await collectProblemSummary({
          productFolder: this.options.productFolder, owner: bound.owner, manifest: input.manifest,
          graph,
          findingKinds: [...input.manifest.kinds.values()].filter((kind) => kind.findings === true).map((kind) => kind.name).sort(),
          settings: input.manifest.problems ?? defaultSettings(),
          ...(repository === undefined ? {} : { repository }),
          resolve: async url => (await (resolver ??= openResolver())).resolve(url), findings: input.manifest.findings,
          ...(this.writer.plan === undefined ? {} : { unplaced: this.writer.plan.unplaced }),
          dismissed,
          ...(question === undefined ? {} : { agentQuestions: await bound.owner.transaction('snapshot', async executor => await readWaitingQuestions(executor, question, { contract: graphContractOf(input.manifest), limit: WAITING_QUESTIONS_SHOWN })) }),
        });
        leaving.throwIfAborted();
        this.problemReadBudget(input.started);
        const summary: ProblemSummary = { revision: key, ...collected.summary };
        const result = { summary, otherProblems: collected.otherProblems, dismissed };
        if ((this.problemsSummaryCache?.sequence ?? 0) < sequence) {
          if (this.problemsSummaryCache?.key !== key) this.problemsGroupPageCache.clear();
          this.problemsSummaryCache = { key, sequence, ...result };
        }
        return result;
      } finally {
        await bound.close();
      }
    });
    const nextFlight = { key, read };
    this.problemsReads.add(read);
    this.problemsSummaryFlight = nextFlight;
    void read.promise.then(() => undefined, () => undefined).then(() => {
      this.problemsReads.delete(read);
      if (this.problemsSummaryFlight === nextFlight) this.problemsSummaryFlight = undefined;
    });
    return read.join(signal);
  }

  /** Coalesces concurrent evidence-applicability group page reads for the same graph revision and slice key. */
  private evidenceGroupPageFor(
    input: ProblemRead,
    query: {
      readonly rule: string;
      readonly offset: number;
      readonly limit: number;
      readonly kind?: 'unavailable' | 'stale';
    },
    signal: AbortSignal | undefined,
  ): Promise<ProblemGroupPage> {
    const pageKey = `${input.key}|${query.kind ?? ''}|${String(query.offset)}|${String(query.limit)}`;
    const cached = this.problemsGroupPageCache.get(pageKey);
    if (cached?.key === input.key) return Promise.resolve(cached.page);
    signal?.throwIfAborted();
    const flight = this.problemsGroupPageFlight.get(pageKey);
    if (flight !== undefined && flight.acceptsReaders) return flight.join(signal);
    const read = sharedRead<ProblemGroupPage>(async (leaving) => {
      let currentKey = input.key;
      for (let attempt = 0; attempt < 2; attempt++) {
        const entry = await this.problemsSummaryFor({ manifest: input.manifest, owner: input.owner, key: currentKey, started: input.started }, leaving);
        const budget = this.problemReadBudget(input.started);
        const bound = boundedReadOwner(input.owner, { deadlineMs: budget, connections: PROBLEMS_CONNECTIONS, share: this.problemsConnections, signal: leaving });
        try {
          const kinds = graphKindsOf(input.manifest);
          const graph = new GraphReader(bound.owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(input.manifest), input.manifest);
          // Reuse the exact dismissed set captured for entry.summary.revision so page slices never drift under one revision.
          const page = await readEvidenceProblemPage({
            owner: bound.owner,
            manifest: input.manifest,
            settings: input.manifest.problems ?? defaultSettings(),
            dismissed: entry.dismissed,
            offset: query.offset,
            limit: query.limit,
            ...(query.kind === undefined ? {} : { kind: query.kind }),
          });
          const afterKey = await this.problemsKey(undefined, input.owner);
          if (afterKey !== currentKey && attempt === 0) {
            currentKey = afterKey;
            continue;
          }
          const problems = await linkProblemsSlice(page.problems, graph, input.manifest);
          const result: ProblemGroupPage = { revision: entry.summary.revision, rule: query.rule, section: 'wiki', total: page.total, offset: page.offset, limit: page.limit, hasMore: page.hasMore, problems };
          const cacheKey = `${currentKey}|${query.kind ?? ''}|${String(query.offset)}|${String(query.limit)}`;
          if (this.problemsGroupPageCache.size >= 64) this.problemsGroupPageCache.clear();
          this.problemsGroupPageCache.set(cacheKey, { key: currentKey, page: result });
          return result;
        } finally {
          await bound.close();
        }
      }
      throw new LoopRefusal(504, `the problems did not finish within ${String(this.readDeadlineMs)} ms; open the page again to read them`);
    });
    this.problemsReads.add(read);
    this.problemsGroupPageFlight.set(pageKey, read);
    void read.promise.then(() => undefined, () => undefined).then(() => {
      this.problemsReads.delete(read);
      if (this.problemsGroupPageFlight.get(pageKey) === read) this.problemsGroupPageFlight.delete(pageKey);
    });
    return read.join(signal);
  }

  /** Targeted lookup of a single problem by id (`<rule>\0<identity>`) without collecting all rules or linking all rows. */
  private async findProblemById(id: string, withTaskLink: boolean): Promise<{ problem: Problem; label?: Readonly<Record<string, string>> } | undefined> {
    const [rule, ...rest] = id.split('\u0000');
    const identity = rest.join('\u0000');
    if (rule === undefined || identity === '') return undefined;
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const read = await this.manifestRead(product.folder);
    if (!read.present) return undefined;
    const owner: DatabaseOwner = await this.open();
    const started = performance.now();
    const settings = read.manifest.problems ?? defaultSettings();
    const ruleLabel = settings.rules[rule]?.label;
    try {
      const budget = this.problemReadBudget(started);
      const bound = boundedReadOwner(owner, { deadlineMs: budget, connections: PROBLEMS_CONNECTIONS, share: this.problemsConnections });
      try {
        const kinds = graphKindsOf(read.manifest);
        const graph = new GraphReader(bound.owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(read.manifest), read.manifest);
        if (rule === 'evidence-applicability') {
          // Targeted O(1) lookup by rule and id: works on cold cache without triggering full summary.
          const dismissals = await graphProblemDismissals(graph);
          const dismissed = new Set(dismissals.map((item) => item.id));
          const found = await findEvidenceProblemById({ owner: bound.owner, manifest: read.manifest, settings, dismissed, id });
          if (found === undefined) return undefined;
          const problem = withTaskLink ? (await linkProblemsSlice([found], graph, read.manifest))[0]! : found;
          return { problem, ...(ruleLabel === undefined ? {} : { label: { ...ruleLabel } }) };
        }
        // For non-evidence rules: use warm cache if available, otherwise collect ONLY non-evidence rules (never evidence-applicability).
        const key = await this.problemsKey(undefined, bound.owner);
        let found: Problem | undefined;
        let categoryLabel: Readonly<Record<string, string>> | undefined = ruleLabel;
        if (this.problemsSummaryCache?.key === key) {
          found = this.problemsSummaryCache.otherProblems.find((candidate) => candidate.id === id);
          if (found !== undefined) {
            categoryLabel = this.problemsSummaryCache.summary.categories.find((category) => category.rule === found!.rule)?.label ?? ruleLabel;
          }
        } else {
          const repository = this.singleRepository(read.manifest);
          const question = questionProjection(read.manifest);
          const dismissals = await graphProblemDismissals(graph);
          const dismissed = new Set(dismissals.map((item) => item.id));
          let resolver: Promise<Resolver> | undefined;
          const openResolver = async (): Promise<Resolver> => {
            const [markdownRead, documents] = await allOrFirst([
              graphMarkdownEntities(graph, pageOpinionKinds(read.manifest, kinds.generated)), documentOpinions(graph, read.manifest),
            ] as const);
            return new Resolver({ graph, documents, markdown: new Map(markdownRead.entities.map(entity => [entity.id, entity])),
              declared: kind => read.manifest.kinds.has(kind), repositories: () => [...this.pins.keys()].sort(byCodePoint), locate: () => undefined });
          };
          const collected = await collectNonEvidenceProblems({
            productFolder: this.options.productFolder, owner: bound.owner, manifest: read.manifest, graph,
            findingKinds: [...read.manifest.kinds.values()].filter((kind) => kind.findings === true).map((kind) => kind.name).sort(),
            settings,
            ...(repository === undefined ? {} : { repository }),
            resolve: async url => (await (resolver ??= openResolver())).resolve(url), findings: read.manifest.findings,
            ...(this.writer.plan === undefined ? {} : { unplaced: this.writer.plan.unplaced }),
            dismissed,
            ...(question === undefined ? {} : { agentQuestions: await bound.owner.transaction('snapshot', async executor => await readWaitingQuestions(executor, question, { contract: graphContractOf(read.manifest), limit: WAITING_QUESTIONS_SHOWN })) }),
          });
          found = collected.problems.find((candidate) => candidate.id === id);
          if (found !== undefined) {
            categoryLabel = collected.categories.find((category) => category.rule === found!.rule)?.label ?? ruleLabel;
          }
        }
        if (found === undefined) return undefined;
        const problem = withTaskLink ? (await linkProblemsSlice([found], graph, read.manifest))[0]! : found;
        return { problem, ...(categoryLabel === undefined ? {} : { label: categoryLabel }) };
      } finally {
        await bound.close();
      }
    } catch (error) {
      if (!isReadBound(error)) throw error;
      throw new LoopRefusal(504, `the problems did not finish within ${String(this.readDeadlineMs)} ms; open the page again to read them`);
    }
  }

  /**
   * «Не проблема»: the person's reason becomes a file in the product repository, committed as the person, and the
   * problem is left out of the page from now on. A problem the page no longer lists is refused with its id.
   */
  async dismissProblem(id: string, reason: string): Promise<{ file: string; committed: boolean; note?: string; commit?: string }> {
    const [rule, ...rest] = id.split('\u0000');
    const identity = rest.join('\u0000');
    if (rule === undefined || identity === '') throw new LoopRefusal(400, `${join(this.folder, 'docs/problems')}:1: the problem id ${JSON.stringify(id)} is not <rule>\\0<identity>`);
    const found = await this.findProblemById(id, false);
    if (found === undefined) throw new LoopRefusal(404, `${join(this.folder, 'docs/problems')}:1: there is no problem ${JSON.stringify(id)} in the current listing: its rule, place or inputs changed, so the page offers no such problem`);
    const problem = found.problem;
    const by = await localIdentity(this.options.productFolder, { ...process.env, ...(this.options.env ?? {}) } as NodeJS.ProcessEnv);
    const at = (this.options.now?.() ?? new Date()).toISOString();
    let written: ReturnType<typeof writeProblemDismissal>;
    try {
      written = writeProblemDismissal({ productFolder: this.options.productFolder, rule, identity, place: problem.place.label, reason, by, at });
    } catch (error) {
      throw new LoopRefusal(400, (error as Error).message);
    }
    const committed = await commitFiles(this.options.productFolder, [written.file], `Record that a problem is not one\n\nTask: madarch-m38l.19`, by, { ...process.env, ...(this.options.env ?? {}) } as NodeJS.ProcessEnv);
    this.problemsCache.clear();
    this.problemsSummaryCache = undefined; this.problemsGroupPageCache.clear();
    this.notify();
    return { file: written.file, ...committed };
  }

  /**
   * «Создать задачу» (madarch-64o5.104, the owner's rule of 2026-11-13): the problem becomes a task entity through the one
   * write path the agent uses, and the write's source is the person who pressed. The task names the problem, its
   * place and its statement; a problem that already has its task answers that task, so a second press opens it instead of
   * writing another. A refusal is said in the language the pages are written in, and names no file of this machine.
   */
  async createProblemTask(id: string): Promise<{ task: ProblemLink; state: 'created' | 'existing' }> {
    const read = await this.manifestRead(this.folder);
    const language = problemTaskLanguage(read.present ? read.manifest.language : undefined);
    const found = await this.findProblemById(id, true);
    if (found === undefined) throw new LoopRefusal(404, problemTaskRefusal(language, 'not-listed'));
    const problem = found.problem;
    if (problem.task !== undefined) return { task: problem.task, state: 'existing' };
    let by: Author;
    try {
      by = await localIdentity(this.options.productFolder, { ...process.env, ...(this.options.env ?? {}) } as NodeJS.ProcessEnv);
    } catch {
      throw new LoopRefusal(409, problemTaskRefusal(language, 'no-identity'));
    }
    const record = problemTaskRecord(problem, { language, ...(found.label === undefined ? {} : { label: found.label }) });
    let written: Awaited<ReturnType<KnowledgeProduct['putEntity']>>;
    const binding = read.present ? read.manifest.semanticBindings?.get('problem-task') : undefined;
    if (!binding || !read.present) throw new LoopRefusal(409, problemTaskRefusal(language, 'write-refused'));
    try {
      const owner: DatabaseOwner = await this.open();
      const kinds = graphKindsOf(read.manifest);
      const graph = new GraphReader(owner, () => this.validAt(), undefined, undefined, kinds.declared, kinds.generated, kinds.edges, graphContractOf(read.manifest));
      const targets = typeof problem.entity?.key !== 'string' ? [] : await graph.find(problem.entity.key);
      if (targets.length > 1) throw new WriteRefusal('the problem names more than one graph entity');
      if (typeof problem.entity?.key === 'string' && targets.length === 0) throw new WriteRefusal('the problem graph target is missing');
      const target = targets[0];
      if (target && !target.uid) throw new WriteRefusal('the problem graph target has no stable UID');
      const fingerprint = problemFingerprint(problem, target?.uid ?? null);
      const source = { ...problemTaskSource(by), operationId: fingerprint };
      written = await executeManualOperation(owner, source, { kind: 'problem-task', input: {
        rule: problem.rule, fingerprint, reason: record.statement,
        title: record.title, description: record.body,
        ...(target?.uid === undefined ? {} : { about: { kind: target.kind, key: {}, uid: target.uid } }),
      } }, await personOperationBinding(owner, withAssertionContract(writeContractOf(read.manifest)), 'problem-task', by.name));
    } catch (error) {
      // The graph's own refusal is said in the reader's language, and their reason is kept in the server's log; every other
      // failure is a defect of this process and is not dressed up as the reader's.
      if (!(error instanceof WriteRefusal)) throw error;
      throw new LoopRefusal(409, problemTaskRefusal(language, 'write-refused'));
    }
    if (written.uid === undefined) throw new LoopRefusal(409, problemTaskRefusal(language, 'write-refused'));
    // Nothing written means the task stood exactly as this press states it: another press made it, and this one found it.
    const state = written.written === 0 ? 'existing' as const : 'created' as const;
    if (state === 'created') { this.problemsCache.clear(); this.problemsSummaryCache = undefined; this.problemsGroupPageCache.clear(); this.notify(); }
    return { task: { label: record.title, href: entityPageAddress(binding.kind, written.uid), key: `${binding.kind}:${written.uid}` }, state };
  }

  async refreshPlan(language?: string): Promise<{ available: true; plan: RefreshPlan; language: { from: string | null; to: string; changed: boolean }; commitsNotRead: number | null } | { available: false; reason: string }> {
    const product = this.product();
    if ('message' in product) throw new WikiReadError(product.message);
    const file = join(product.folder, KINDS_FILE);
    const read = await this.manifestRead(product.folder);
    // A product with no publication yet is said so by the one sentence a reader can act on: start the fill once.
    if (!read.present) return { available: false, reason: this.pins.size === 0 ? 'nothing has been read from the code yet: start the fill once to read it' : `the product has no ${file} in the graph` };
    const repository = this.singleRepository(read.manifest);
    if (repository === undefined) return { available: false, reason: this.pins.size === 0 ? 'nothing has been read from the code yet: start the fill once to read it' : 'the pages are written from one code repository and this product declares more or fewer' };
    const current = read.manifest.language ?? 'en';
    const wanted = language ?? current;
    const written = this.pagesLanguage();
    const changed = written !== undefined ? written !== wanted : language !== undefined && language !== current;
    const { graph } = await this.graphAndManifest();
    const planned = await planRefresh({ graph, manifest: read.manifest, productFolder: this.options.productFolder, repository, commit: repository.commit, language: { from: written ?? current, to: wanted, changed } });
    let commitsNotRead: number | null = null;
    try {
      const { stdout } = await execFileAsync('git', ['rev-list', '--count', `${repository.commit}..HEAD`], { cwd: repository.path, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
      commitsNotRead = Number(stdout.trim());
    } catch {
      commitsNotRead = null;
    }
    return { available: true, plan: planned.plan, language: { from: written ?? current, to: wanted, changed }, commitsNotRead: Number.isInteger(commitsNotRead) ? commitsNotRead : null };
  }

  /** Stops a running fill at its next commit and closes the store. */
  async close(): Promise<void> {
    this.closed = true;
    this.publicationWait.abort(new Error('the wiki is shutting down'));
    if (this.idleTimer !== undefined) clearInterval(this.idleTimer);
    // The store's wake is the pages' own: it ends before the store it listens to, and a wake that was still being asked
    // for is never asked for again.
    await this.changeWatch?.catch(() => undefined);
    await this.stopChangeWatch();
    await this.writerAgent?.close().catch(() => undefined);
    await this.fillRun?.control('stop').catch(() => undefined);
    await this.running?.catch(() => undefined);
    // The graph verdicts own a connection of their own for their snapshot, and a close that returned before they ended
    // left it open under a store a caller then removed: an unhandled postmaster-exit error between tests
    // (madarch-8bdc.2.9).
    await this.verdictRun?.catch(() => undefined);
    // The listings hold the store's own connections: they end here, and the store closes only after them (ALX-2100).
    const listings = [...this.problemsReads];
    for (const listing of listings) listing.cancel(new Error('the wiki is shutting down'));
    await Promise.allSettled(listings.map((listing) => listing.promise));
    await this.opening?.catch(() => undefined);
    await this.swapping.catch(() => undefined);
    this.listeners.clear();
    await this.fillQueue?.stop().catch(() => undefined);
    this.fillQueue = undefined;
    await this.storeOpening?.then((owner) => owner?.close()).catch(() => undefined);
    this.storeOpening = undefined;
    this.reader = undefined;
    this.fillStateMemo = undefined;
    this.fillRunListMemo = undefined;
    this.fillRunDetailMemo?.clear();
    this.fillRunStepHistoryMemo?.clear();
    this.fillPlanForecastMemo?.clear();
    this.opening = undefined;
  }
}

/** What a repository was filled to: the graph's repository entity and its as-is edge, read with the snapshot it belongs to. */
export interface RepositoryPin {
  name: string;
  /** The repository's web address, as the files producer read its remote; a local path when it has none. */
  url: string;
  /**
   * The repository's node in the temporal graph, which its history reads are keyed by, or `null` when the store holds
   * no temporal reading of it — a store this fill wrote, whose facts are the as-is record tables. It is an id, never
   * the repository's name: a name there made a page fail with `invalid input syntax for type bigint`.
   */
  scope: string | null;
  head: string;
  /** The commit the graph holds for the repository, and the effective time it was read at. */
  commit: string;
  effectiveTime: string;
  commits: number;
  filledCommits: number;
}

/** The products home's knowledge wikis: one per product folder, created when first asked for. */
export class KnowledgeHost {
  private readonly products = new Map<string, KnowledgeProduct>();
  /** The root the products' stores stand in: what the fill role of this server is told to watch (madarch-8bdc.9). */
  readonly root: string;

  constructor(private readonly storeRoot: string, private readonly now?: () => Date, private readonly extra: Pick<KnowledgeProductOptions, 'env' | 'agentFactory' | 'errorLog' | 'snapshotMs' | 'choicesQuery' | 'fillQueued' | 'readDeadlineMs' | 'daemonStartedAt' | 'directFillRunId'> = {}) {
    this.root = storeRoot;
  }

  of(productFolder: string): KnowledgeProduct {
    const key = resolve(productFolder);
    let held = this.products.get(key);
    if (held === undefined) {
      held = new KnowledgeProduct({ productFolder: key, storeRoot: this.storeRoot, ...(this.now === undefined ? {} : { now: this.now }), ...this.extra });
      this.products.set(key, held);
    }
    return held;
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled([...this.products.values()].map((product) => product.close()));
    this.products.clear();
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
}

function stampAtLeast(candidate: string, required: string): boolean {
  if (required === '-') return true;
  if (candidate === '-') return false;
  return BigInt(candidate) >= BigInt(required);
}
