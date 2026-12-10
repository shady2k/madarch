/** Fill stage contracts: declared work, tracked reads, trusted immediate operations and outcomes. */
import { type TSchema } from 'typebox';
import type { OuterTransaction } from '../history-types.js';
import type { AcpMcpServer } from './acp.js';

/** How much of the product one capability or fact kind is about. */
type CapabilityScope = 'product' | 'repository' | 'package' | 'cluster' | 'file';

/**
 * What freshness a consumed capability needs: `any` accepts the last
 * published facts of any age, `current` asks the publication to recheck
 * what the unit read (decision 0027, staleness from tracked reads).
 */
type CapabilityFreshness = 'any' | 'current';

/** One capability a stage consumes, with the scope and freshness it needs. */
interface StageConsumes {
  /** The capability's name, the graph's own vocabulary (for example `product-graph`). */
  capability: string;
  /** The scope the stage reads the capability at. */
  scope: CapabilityScope;
  /** The freshness the stage needs, `any` where it is left out. */
  freshness?: CapabilityFreshness;
}

/** One fact kind a stage produces, with its schema version and ownership scope. */
interface StageProduces {
  /** The fact kind's name, in the fill's own namespace, never a registry kind's. */
  kind: string;
  /** The schema version the kind's facts are written in. */
  schemaVersion: number;
  /** The ownership scope the stage writes: publication replaces only this stage's facts. */
  scope: CapabilityScope;
}

/** The bounded unit limits of one stage (decision 0026 and 0027's numbers). */
export interface StageLimits {
  /** The unit's context window in tokens: 272_000, never a million. */
  contextTokens: number;
  /** The fraction of the window where the unit is told to wrap up: 0.7. */
  wrapAtFraction: number;
  /** The fraction where the unit is stopped hard: 0.8, the rest for reasoning and the answer. */
  stopAtFraction: number;
  /** The most turns one unit may take: about 30. */
  maxTurns: number;
  /** The most wall-clock time one unit may take: about 10 minutes. */
  maxDurationMs: number;
  /** The most output one unit may write: 16_000 tokens. */
  maxOutputTokens: number;
}

/**
 * The ownership scope a stage's facts about the product itself are published at: one of the contract's own scope words
 * (`CapabilityScope`), stated once here so a declaration that claims such a fact names the type's value rather than
 * spelling the word (madarch-56a80 — the word is also the name of a starter-catalogue kind, and a literal of it in a
 * declaration reads as product data to the architecture's gate).
 */
export const PRODUCT_FACT_SCOPE: CapabilityScope = 'product';

/** The limits decision 0026 and 0027 fix for every agent stage. */
export const DEFAULT_STAGE_LIMITS: StageLimits = {
  contextTokens: 272_000,
  wrapAtFraction: 0.7,
  stopAtFraction: 0.8,
  maxTurns: 30,
  maxDurationMs: 10 * 60 * 1000,
  maxOutputTokens: 16_000,
};

/** A stage's own defaults, before the product's configuration speaks. */
export interface StageDefaults {
  /** Whether the stage runs when the product's configuration says nothing. */
  enabled: boolean;
  /** How many units of the stage may run at once. */
  concurrency: number;
  /** The stage's unit limits; the defaults above are the agent stages' own. */
  limits: StageLimits;
  /**
   * The stage's own default configuration, which the product's
   * `fill.stages.<id>.config` replaces whole rather than field by field. It is
   * a JSON value, judged against the stage's `configSchema` like a written one,
   * and `{}` where the stage has nothing to configure: a stage whose schema
   * requires a setting declares it here, since a run that found no
   * configuration would otherwise hand the stage a value its own schema
   * refuses. `undefined` is refused rather than read: a stage that declared
   * nothing would run with a configuration its own declaration never stated.
   */
  config: unknown;
}

/** The defaults a stage falls back to where its declaration says nothing. */
export const DEFAULT_STAGE_DEFAULTS: StageDefaults = {
  enabled: true,
  concurrency: 1,
  limits: DEFAULT_STAGE_LIMITS,
  config: {},
};

/** The split bounds one run holds: the fan-out one split may seal and the depth it may nest to. */
export interface SplitBounds {
  readonly fanout: number;
  readonly depth: number;
}

/**
 * The split bounds a run holds when its caller names none. They stand on the stage contract rather than in the
 * orchestrator's own limits, because a stage that splits its own work reads them (madarch-56a80): the stage asks the
 * run for these bounds and falls back to these numbers, so it needs no import of the orchestrator, and the
 * orchestrator's own default is this same value.
 */
export const DEFAULT_SPLIT_BOUNDS: SplitBounds = { fanout: 8, depth: 3 };

// ---- what a stage runs in and returns --------------------------------------

/** One unit of a stage's work: a stable identity and the scope it covers. */
export interface StageUnitScope {
  /** The unit's stable id, never carrying a run id (decision 0026). */
  id: string;
  /** What the unit covers, in the graph's own terms. */
  scope: string;
  /** The unit's estimated size in tokens, when the plan can name one. */
  estimatedTokens?: number;
}

/** What a stage's `plan` returns: the units the graph gives it, split until each fits. */
export interface StagePlan {
  units: readonly StageUnitScope[];
  /**
   * The plan found a producer's inputs but nothing in them: `nothing-found`
   * distinguishes it from a plan with no units for want of any input
   * (decision 0027, "no producer" from "producer found nothing").
   */
  coverage?: 'planned' | 'nothing-found';
}

/** A tracked graph read: the query and its result membership are recorded for staleness. */
export interface StageGraphReader {
  /** Runs one read against the pinned snapshot and records it as the unit's dependency. */
  query(text: string): Promise<readonly unknown[]>;
}


/** How a stage reports its progress while a unit runs. */
interface StageProgress {
  (note: string, fraction?: number): void;
}

/**
 * One child of the set this unit generation sealed, as the run holds it: the unit's
 * own id in the stage's vocabulary, the generation the split sealed for it, and the
 * moment the seal was made.
 */
interface StageSealedChild {
  /** The child's unit id, in the store's namespaced form (`<stage>/<stage unit id>`). */
  readonly unitId: string;
  /** The generation the split sealed, which the parent's join is for. */
  readonly generation: number;
  /** When the split sealed it, in the run's own milliseconds. */
  readonly sealedAt: number;
  /** The scope written with the child's plan. */
  readonly scope?: string;
}

/** One stage unit as `execute` runs it. */
export interface StageUnit {
  id: string;
  scope: string;
}

/** The limits a product may override on one stage, each optional. */
export type StageLimitOverrides = Partial<StageLimits>;

/**
 * One stage's entry in the product's configuration, `fill.stages.<id>`: the
 * fields the product may set, each absent where the product says nothing.
 */
export interface FillStageConfigurationEntry {
  /** Whether the stage runs; where it is left out, the stage's own default holds. */
  enabled?: boolean;
  /** How many units of the stage may run at once; where it is left out, the stage's own default holds. */
  concurrency?: number;
  /** The unit limits this product overrides; the rest keep the stage's own defaults. */
  limits?: StageLimitOverrides;
  /** The stage's own configuration, judged against the stage's `configSchema`. */
  config?: unknown;
}

/** The configuration a stage runs with, after the product's configuration spoke. */
export interface ResolvedStageConfiguration {
  id: string;
  version: number;
  enabled: boolean;
  concurrency: number;
  limits: StageLimits;
  /**
   * The stage's own configuration: the product's `fill.stages.<id>.config`
   * where it wrote one, else the stage's declared default, already judged
   * against the stage's `configSchema`.
   */
  config: unknown;
}

/**
 * The MCP server one unit's attempt runs its tools through, as the host that opened
 * it hands it over (0026, "Agents and tools"): the server a stage attaches to the
 * unit's ACP session, and the call that forgets its session when the attempt ends.
 */
export interface StageUnitTools {
  /** The server to attach to the unit's ACP session (`connection.newSession({ mcpServers })`, `src/fill/acp.ts`). */
  readonly mcpServer: AcpMcpServer;
  /**
   * What the unit's server has answered so far, in tokens, where the host counts it: 0026's
   * limits count "the session and the server", and a host that does not count answers
   * nothing here (the unit's own agent report is then the only figure above the prompts).
   */
  answered?(): number;
  /** Forgets the session: called when the attempt ends, whatever it ended with. */
  close(): void;
}

/**
 * One existing operation receipt and one atomic group inside it, as a finalizing unit
 * names them (decision 0027, the stage barrier). The reference carries no body, no
 * source, no capability and no precondition: everything the replay writes is read
 * from the receipt the original producer recorded, under the writer's own lock.
 */
export interface DeferredOperationRef {
  /** The original producer's stage unit id, in the stage's own vocabulary (`disk:code.repository`). */
  readonly unitId: string;
  /** The generation whose attempt recorded the receipt's group. */
  readonly generation: number;
  /** The operation key of the receipt the group was recorded in. */
  readonly operationKey: string;
  /** The atomic group's key inside that receipt. */
  readonly groupKey: string;
}

/** What replaying one deferred group answered. */
export type ReplayDeferredResult =
  | {
    /** `applied` where this call wrote the group, `existing` where an earlier replay of it stands. */
    readonly status: 'applied' | 'existing';
    /** How many statements the group's write carried: vertices, their assertions, edges and removals. */
    readonly written: number;
  }
  | {
    /**
     * `blocked` where the group's retirements are still held: nothing was written, and the typed blockers say
     * what holds them — a `restrict` child role, or an active edge another source states. Repeating the same
     * replay cannot change that, so a finalizing pass reports it instead of looping.
     */
    readonly status: 'blocked';
    /** The typed blockers that stand: the subject, the role or edge, and what still holds it. */
    readonly blockers: readonly import('../graph/write.js').RetirementBlocker[];
  };

/** What a stage's `execute` runs in: never a database, never a file path. */
export interface StageContext {
  /** A required role with no producer in this run and no active parent when the unit starts. */
  readonly inapplicableParentKinds?: readonly string[];
  /** Whether THIS run's plan holds the stage's finalizing barrier, read from the plan rows of the run. */
  readonly finalizerPlanned?: boolean;
  readonly completeOutcome?: (outcome:import('./producer-outcomes.js').ProducerOutcomeDraft)=>void;
  readonly operationSourceUid?: string;
  readonly operationUnitUid?: string;
  readonly operationAttempt?: { readonly generation: number; readonly attempt: number };
  readonly openTextQuestion?: import('../graph/operation-host.js').OperationHost['openTextQuestion'];
  readonly writeAgentUsage?: (records: readonly import('../graph/agent-usage.js').AgentUsageRecord[]) => Promise<void>;
  /** The turn's normalized journal, admitted as a best effort of its own (madarch-47vw.1). */
  readonly writeAgentJournal?: (journal: { readonly entries: readonly import('../graph/agent-journal.js').AgentJournalEntry[]; readonly dropped: number }) => Promise<void>;
  readonly executeOperation?: <Result>(key:string,request:unknown,apply:(tx:import('../history-types.js').OuterTransaction,context:import('../graph/operation-host.js').OperationWriteContext)=>Promise<Result>,preconditions?:readonly import('../graph/operation-host.js').OperationPrecondition[],agentSubmission?:true)=>Promise<Result>;
  /**
   * Replays one atomic group an earlier unit's receipt recorded `deferred`, where the
   * stage is the run's finalizing barrier. The stage hands over only the reference: the
   * writer reads the group's immutable body and preconditions from the original receipt,
   * derives the original producer's capability from the product's declarations at the
   * pinned revision, and verifies this attempt's authority under its own lock. The
   * assertion source stays the original producer's; the lease, state and new receipt
   * belong to the active barrier. Absent where the run wired no such seam.
   */
  readonly replayDeferredOperation?: (ref: DeferredOperationRef) => Promise<ReplayDeferredResult>;
  /**
   * The deferred groups this barrier still has to replay, as the store records them: each group a root the barrier
   * waits for — or a generation a sealed join chain reaches from one — confirmed in a clean completion, and no
   * replay under this barrier has closed. The answer is in code-point order and reads only the run's own units, so
   * a barrier asks once for the whole set instead of walking the graph per group. Absent where the host wired no
   * such seam.
   */
  readonly openDeferred?: () => Promise<readonly import('../graph/fill-orchestration.js').OpenDeferredGroup[]>;
  /** The run owning this attempt; omitted only by standalone stage callers. */
  readonly runId?: string;
  /** The unit being run. */
  unit: StageUnit;
  /**
   * The unit's own MCP server, where the stage declared `usesTools` and the run has
   * a host that opens one; absent for a stage whose units run no agent. A stage that
   * runs an agent refuses to run without it rather than starting an agent that
   * cannot read.
   */
  tools?: StageUnitTools;
  /** The stage's resolved configuration for this run. */
  config: ResolvedStageConfiguration;
  /** Tracked reads of the pinned graph. */
  graph: StageGraphReader;
  /** Progress the run's view shows. */
  progress: StageProgress;
  /** Cancelled when the run or the unit is cancelled. */
  signal: AbortSignal;
  /**
   * The split bounds this run holds, as the orchestrator's own effective limits: the fan-out one split may seal and
   * the depth the run may nest to. A stage that splits its own work uses these and not its own defaults, so the
   * splits it asks for are the ones this run accepts (ALX-2118).
   */
  readonly split?: SplitBounds;
  /**
   * The child set this generation sealed, when it stands: a unit that split and was
   * joined (decision 0027) finds its sealed children here, so it can tell its first
   * attempt from the attempt that follows its join without reading the graph for an
   * answer that moves — a read is recorded as the generation's dependency, and an
   * empty answer a child's publication turns non-empty would refuse the unit's own
   * publication at the recheck. A generation that sealed nothing is handed none:
   * the field is absent, never an empty list.
   */
  readonly sealedChildren?: readonly StageSealedChild[];
}

/**
 * The bounds a stage's own split declares: a key plan is the stage's own validated list of partitions, split by the
 * stage itself rather than by an answer the plugin gave, and the levels the list needs are what bound it. The
 * orchestrator reads this to tell such a split from an arbitrary one, whose depth the run's own bound governs
 * (ALX-2118).
 */
export interface StageSplitPlan {
  /** The kind of split: 'key-plan' — the stage's own validated key plan. */
  readonly kind: 'key-plan';
  /**
   * The depth the plan's tree may reach: the levels the run may nest for it. The plan computes it from the size of
   * the list it holds, so it is finite and a repository of any size has one.
   */
  readonly levels: number;
}

/** How `execute` ends: a draft to publish, a split into children, or a block. */
export type StageExecutionResult =
  | { outcome: 'draft' }
  | { outcome: 'split'; children: readonly StageUnitScope[]; readonly plan?: StageSplitPlan }
  | { outcome: 'blocked'; reason: string };

/** The shape of a stage id: a word, the same shape a product's configuration may name. */
export const STAGE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;

/** A stage of the fill, as one module declares it (decision 0027). */
export interface FillUnitScheduling {
  readonly after: readonly string[];
  readonly afterSettled?: readonly string[];
  /** Each role requires one visible parent. Its producers must settle without a failure. */
  readonly requiredParents?: readonly { readonly kinds: readonly string[]; readonly producers: readonly string[] }[];
  readonly group: string;
  readonly concurrency: number;
  readonly reuseAcrossRuns?: boolean;
}

export interface FillStage {
  /** The stage's id, unique in the registry. */
  id: string;
  /** The stage module's own version, bumped when its behaviour changes. */
  version: number;
  /** The capabilities the stage needs: required ones gate the graph, optional ones are read when present. */
  consumes: { readonly required: readonly StageConsumes[]; readonly optional: readonly StageConsumes[] };
  /** The fact kinds the stage produces, each with schema version and ownership scope. */
  produces: readonly StageProduces[];
  /** An optional ordering beside the capability-derived edges: run after these stages when they run. */
  after?: readonly string[];
  /**
   * The unit id of this stage's finalizing barrier, where its plan may hold one (decision 0027). A run that plans that
   * unit admits a final `facts.apply`; one that does not refuses it, because nothing would finish a deferred group
   * (ALX-2107). Left out, the stage plans no barrier and never defers.
   */
  finalizesDeferred?: string;
  /** The schema of the stage's own configuration, as the product's configuration may set it. */
  configSchema: TSchema;
  /** The stage's defaults, before the product's configuration speaks. */
  defaults: StageDefaults;
  /** A semantic bound when units must publish in plan order. Larger configured concurrency is refused. */
  readonly maxConcurrency?: number;
  /**
   * Declaration-derived dependencies and a shared admission limit for one unit's producer.
   * `scope` is the unit's own `UnitPlanRecord.scope` — the store's record of what the unit
   * covers — so a stage whose dependencies follow from the plan (the run's finalizing
   * barrier) answers from it rather than from a second table. `reuseAcrossRuns: false`
   * states that a published generation of the unit is never inherited into a later run;
   * left out, a unit is inherited exactly as decision 0026's cache key says.
   * `afterSettled` waits for a dependency in the current plan to finish, regardless of its outcome.
   */
  unitScheduling?(id: string, scope?: string): FillUnitScheduling;
  /** Check one role in the same graph view and transaction as the unit's admission. */
  requiredParentAvailable?(tx: OuterTransaction, kinds: readonly string[]): Promise<boolean>;
  /**
   * Whether the stage is one of decision 0033's static stages: its units read one
   * file's bytes and bounded graph queries through `StageContext.static`, and its
   * draft writes graph nodes and edges that the publication's transaction applies
   * to the 0028 graph. A host dispatches on this marker, never on a stage id a
   * product could reuse.
   */
  readonly staticReading?: boolean;
  /**
   * Whether the stage's units read and write through the unit's own MCP server
   * (0026, "Agents and tools"). A stage that declares it is handed
   * `StageContext.tools` by the run; a stage that leaves it out is handed none, and
   * no server is opened for its units.
   */
  usesTools?: boolean;
  /**
   * The versions that decide what a stage's units read and answer beside its own: the prompt it
   * sends, the answer schema it asks for, the model it drives (decision 0026, "Updates": a unit's
   * cache key is its reads, its spans, its inputs and "the prompt, schema and model versions").
   * Recorded with every unit's plan, so a unit planned under one of them is replaced when a run
   * resolves another; a stage whose prompt cannot change names none. The values are strings a run
   * compares and never reads, and the stage's own `version` is compared beside them.
   */
  cacheVersions?(): Readonly<Record<string, string>>;
  /** Names the stage's units from the graph, without running anything. */
  plan(graph: StageGraphReader): Promise<StagePlan> | StagePlan;
  /** Runs one unit and returns its outcome; the draft writes went through the context. */
  execute(unit: StageUnit, context: StageContext): Promise<StageExecutionResult> | StageExecutionResult;
}

/**
 * What a stage states about itself, apart from the body that plans and runs its units (madarch-56a80): every field a
 * workflow's derivation and a validation of the product's configuration read, and no `plan` or `execute`. A declaration
 * registry holds these, so a reader that names the stages a workflow may name cannot drive one: there is nothing to
 * drive.
 */
export type StageDeclaration = Pick<
  FillStage,
  'id' | 'version' | 'consumes' | 'produces' | 'after' | 'finalizesDeferred' | 'configSchema' | 'defaults' | 'maxConcurrency' | 'usesTools'
>;
