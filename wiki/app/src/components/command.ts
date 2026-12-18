import type { FillStep } from '../../../../src/model/fill-step-view.js';

/**
 * The command client (decision 0036, section 7): the one way a command component asks the server's retained command
 * reads and presses its commands. A page's graph data comes through `/graphql`; the fill's plan, its agents, its runs and
 * its controls are workflow state, not graph data, and they are read here.
 */
import { browserCsrfHeader } from '../lib/browser-authorization.js';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  confirmPublicationPublished, connectionGeneration, connectionState, currentPublicationEpoch, isCatalogueGateOpen,
  onPublicationGateClosed, reportOffline, reportOnline, reportPublication, resetPublicationWhenIdle, useConnection,
  type PublicationState,
} from '../connection.js';
import { i18n } from '../i18n.js';
import { withSpan } from '../trace.js';
import { graphRefusalMessage } from '../graph-refusal.js';

// ---- the answers the commands give -------------------------------------------------------------------------------

/** One field of a selected kind and the plugins that fill it, in plan order. */
export interface FillPlanField {
  readonly field: string;
  /** The field's reader-facing name from its declaration, when it declares one. */
  readonly labels?: Readonly<Record<string, string>>;
  readonly producers: readonly string[];
}

/** The graph's recorded applicability of a kind, including its direct ancestor when inherited. */
export interface KindApplicability {
  readonly kind: string;
  readonly state: 'not-searched' | 'applicable' | 'empty' | 'unknown' | 'inapplicable';
  readonly reason: string;
  readonly ancestor?: string;
  readonly evidence: readonly string[];
  readonly contested: boolean;
}

/** One selected kind's place in the plan. */
export interface FillPlanKind {
  readonly kind: string;
  /** The kind's reader-facing name per interface language, as its declaration writes it (ALX-3122). */
  readonly labels?: Readonly<Record<string, { readonly one: string; readonly many: string }>>;
  readonly applicability: KindApplicability;
  readonly fields: readonly FillPlanField[];
  /** The fields an agent fills, alone or beside a producer it refines. */
  readonly agentFields: readonly string[];
  readonly agentOnly?: true;
}

/** One unit the plan runs: an output of a plugin for a kind. */
export interface FillPlanUnit {
  readonly plugin: string;
  readonly kind: string;
}

/** The kinds and fields the agent fills: such a plan runs only once an agent is chosen. */
export interface FillPlanNeed {
  readonly kind: string;
  readonly fields: readonly string[];
}

/** One kind nothing in the manifest produces, with the missing plugin when the manifest names one. */
export interface FillPlanError {
  readonly kind: string;
  readonly fields: readonly string[];
  readonly plugin?: string;
  readonly message: string;
}

/** `POST /api/fill-plans`: the plan of one press, before any unit runs. */
export interface FillPlanAnswer {
  readonly plan: ConfirmableFillPlanView;
}

/**
 * The plan one press confirms (`POST /api/fill-plans`): the view a page draws, the digest the press names, and the executor
 * it was prepared for. The digest covers the selection, the inputs and the executor, so a press that names anything else is
 * refused rather than run (ALX-4105). The graph's own `fillPlan` read answers the view alone: a page that only draws the
 * plan needs no digest.
 */
export interface ConfirmableFillPlanView extends FillPlanView {
  readonly planDigest: string;
  readonly executor: { readonly agent: string | null; readonly model: string | null; readonly reasoning: string | null };
}

export interface FillStepCounters {
  readonly total: number;
  readonly pending: number;
  readonly ready: number;
  readonly waiting: number;
  readonly running: number;
  readonly settled: number;
}

interface FillStepProjection {
  readonly steps: readonly FillStep[];
  readonly runnableCount: number;
  readonly planningClosed: boolean;
  readonly stepCounters: FillStepCounters;
}

export interface FillPlanView extends FillStepProjection {
  readonly plugins: readonly { readonly name: string; readonly labels: Readonly<Record<string, string>>; readonly agent: boolean }[];
  readonly selectedKinds: readonly string[];
  readonly requestedKinds: readonly string[];
  readonly added: readonly { readonly kind: string; readonly neededBy: string }[];
  readonly order: readonly string[];
  readonly units: readonly FillPlanUnit[];
  readonly kinds: readonly FillPlanKind[];
  readonly needsAgent: readonly FillPlanNeed[];
  readonly errors: readonly FillPlanError[];
  readonly skipped: readonly {
    readonly kind: string;
    readonly fields: readonly string[];
    /** The command's own English words; a page reads `code` first and shows this only for a reason it does not know. */
    readonly reason: string;
    readonly code?: 'no-producer' | 'prerequisite-unproduced' | 'input-unproduced' | 'agent-not-asked';
    /** The prerequisite or input kind the code names. */
    readonly subject?: string;
    readonly applicability?: KindApplicability;
    readonly conditional?: true;
  }[];
  readonly pluginsOnly: boolean;
  readonly emptyKinds: readonly { readonly kind: string; readonly state: 'no-producer-declared' }[];
}

/** One agent `GET /api/agents` offers, and the one saved for this product. */
export interface AgentOffer {
  readonly id: string;
  readonly label: string;
  readonly installed: boolean;
  readonly auth: 'configured' | 'missing' | 'unknown';
  readonly authSource: string;
  readonly authDetail: string;
  readonly where: string | null;
  readonly version: string | null;
  readonly install: { readonly kind: 'npm' | 'bundled'; readonly package?: string; readonly version?: string; readonly size?: string; readonly folder?: string; readonly program?: string; readonly note?: string } | null;
}

export interface AgentsAnswer {
  readonly agents: readonly AgentOffer[];
  readonly chosen: { readonly id: string; readonly label: string } | null;
}

/** One option an agent reports, and the values it offers. */
export interface AgentChoiceValue {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface AgentChoice {
  readonly configId: string | null;
  readonly name: string;
  readonly current: string | null;
  readonly values: readonly AgentChoiceValue[];
}

/** What an agent reports of its own model choices (`GET /api/agent-choices`). */
export interface AgentChoicesAnswer {
  readonly agent: { readonly id: string; readonly label: string };
  readonly choices: { readonly model: AgentChoice | null; readonly reasoning: AgentChoice | null };
}

/** One pair a model role is assigned to. */
export interface ModelPair {
  readonly agent: string;
  readonly model?: string;
  readonly reasoning?: string;
}

/** One model role as the settings resolve it. */
export interface ResolvedModelRole {
  readonly role: string;
  readonly pair: ModelPair | null;
  readonly source: 'assigned' | 'fallback' | 'none';
  readonly fallbackFrom?: string;
  readonly note?: string;
}

export interface ModelRoleView {
  readonly defaultRole: string;
  readonly defaultPair: ModelPair | null;
  readonly roles: readonly ResolvedModelRole[];
}

/** `GET /api/product-settings`: how this product is set on this machine. */
export interface ProductSettingsAnswer {
  readonly product: { readonly name: string; readonly id: string };
  readonly folder: string;
  readonly store: string;
  readonly language: string;
  readonly chosenAgent: { readonly id: string; readonly label: string; readonly model?: string; readonly reasoning?: string } | null;
  readonly roles: ModelRoleView;
  readonly agentNames: Readonly<Record<string, string>>;
  readonly bounds: {
    readonly turns: number;
    readonly minutes: number;
    readonly toolCalls: number;
    readonly writeAttempts: number;
    readonly maxDomains: number;
    readonly editorialRequestsPerPage: number;
  };
  /** The cap a fill runs under when the person names none (madarch-64o5.90). */
  /** The optional soft pause: the spend after which a fill pauses; null when the pause is off (owner's decision, 2026-11-30). */
  readonly pauseAfterTokens: number | null;
  /** The token limit the preparation form starts from; null for no limit (ALX-3946). */
  readonly tokenCap: number | null;
  /** The retries per unit the preparation form starts from; null for the engine's own number (ALX-3946). */
  readonly retries: number | null;
  readonly busy: boolean;
}

/** One row of the graph verdict report a person still has to look at (madarch-mwhd.1). */
export interface GraphVerdictRow {
  readonly id: string;
  readonly role: 'node' | 'edge';
  readonly kind: string;
  readonly label: string;
  readonly verdict: string;
  readonly reason: string;
}

/** The saved report's coverage, per verdict and per kind. */
export interface GraphVerdictReport {
  readonly generatedAt: string;
  readonly validatorVersion: string;
  readonly totals: { readonly items: number; readonly valid: number; readonly invalid: number; readonly unreviewed: number };
  readonly reasons: readonly { readonly reason: string; readonly count: number }[];
  readonly byKind: readonly { readonly role: string; readonly kind: string; readonly valid: number; readonly invalid: number; readonly unreviewed: number }[];
}

/** `GET /api/graph-verdicts`: the budgets, the saved report and one page of its non-valid rows. */
export interface GraphVerdictsAnswer {
  readonly file: string;
  readonly budgets: { readonly itemsPerRun: number; readonly modelCallsPerRun: number };
  readonly cached: boolean;
  readonly report?: GraphVerdictReport;
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly rows: readonly GraphVerdictRow[];
}

/** The budgets the saved report is read under: no judge starts. */
export const peekGraphVerdicts = (base: string, signal?: AbortSignal): Promise<GraphVerdictsAnswer> =>
  command(base, '/api/graph-verdicts?peek=1', signal === undefined ? {} : { signal });

/** One page of the rows a person still has to look at. */
export const graphVerdictRows = (base: string, options: { readonly offset: number; readonly limit: number }, signal?: AbortSignal): Promise<GraphVerdictsAnswer> =>
  command(base, `/api/graph-verdicts?verdict=non-valid&limit=${String(options.limit)}&offset=${String(options.offset)}`, signal === undefined ? {} : { signal });

/** Runs one verdict pass and answers its first page. */
export const runGraphVerdicts = (base: string, options: { readonly offset: number; readonly limit: number }): Promise<GraphVerdictsAnswer> =>
  command(base, `/api/graph-verdicts?force=1&verdict=non-valid&limit=${String(options.limit)}&offset=${String(options.offset)}`, { method: 'GET' });

/** Saves what one verdict run may judge. */
export const saveGraphVerdictBudgets = (base: string, itemsPerRun: number, modelCallsPerRun: number): Promise<{ budgets: { itemsPerRun: number; modelCallsPerRun: number } }> =>
  command(base, '/api/graph-verdicts', { method: 'POST', body: JSON.stringify({ itemsPerRun, modelCallsPerRun }) });

/** `POST /api/start-fresh`: removes the pages and the graph, with the plan the person confirmed. */
export const startFresh = (base: string, preview: ResetPlanAnswer): Promise<unknown> =>
  command(base, '/api/start-fresh', { method: 'POST', body: JSON.stringify({ preview }) });

/** Previews the reset command via `GET /api/reset` for its confirmation. */
export const previewReset = (base: string, signal: AbortSignal): Promise<ResetPlanAnswer> =>
  command(base, '/api/reset', { signal });

/** The reset plan the server confirms before it starts a product over. */
export interface ResetPlanAnswer {
  readonly store: readonly string[];
  readonly agentPages: readonly string[];
  readonly keptPages: readonly string[];
  readonly unansweredQuestions: readonly string[];
  readonly keptAnswers: readonly string[];
}

/** `GET /api/settings`: the reader's own role on this machine. */
export interface ReaderSettingsAnswer {
  readonly role: string;
  readonly asked: boolean;
  readonly roles: readonly string[];
  /** Whether this machine and its person chose to run plugins without isolation; null when nobody was asked. */
  readonly pluginsUnconfined: boolean | null;
  /** What the start probe found about this machine's plugin sandbox. */
  readonly pluginIsolation: { readonly capable: boolean; readonly reason: string };
}

/** One place or entity a problem names. */
export interface ProblemLink {
  readonly label: string;
  readonly href: string | null;
  readonly key: string | null;
}

/** One problem the server computed from the graph and the fill. */
export interface Problem {
  readonly id: string;
  readonly identity: string;
  readonly section: string;
  readonly rule: string;
  readonly kind: string;
  readonly sonar: string;
  readonly severity: string;
  readonly closed: boolean;
  readonly place: ProblemLink;
  readonly entity: ProblemLink | null;
  readonly evidence: readonly ProblemLink[];
  readonly scope?: unknown;
  readonly page: string | null;
  readonly pageTitle: string | null;
  readonly statement: string | null;
  readonly sentence: string | null;
  readonly target: string | null;
  /** The problem's sentence as a code the page says in the reader's language, and the values it fills. */
  readonly text: { readonly code: string; readonly args?: Readonly<Record<string, string | number>> };
  readonly file: string;
  readonly line: number | null;
  readonly source?: string;
  readonly by: { readonly name: string; readonly email: string; readonly verified: string } | null;
  readonly at: string | null;
  /** The task a person already opened from this problem: the page links to it instead of offering a second. */
  readonly task?: ProblemLink;
  /**
   * The question this row waits on a person's answer for (ALX-3472): its kind and stable id, written through the one
   * authored path. A row without one offers no answer form.
   */
  readonly answer?: { readonly kind: string; readonly uid: string };
}

/** One press of «Создать задачу»: the task the problem has, and whether this press made it or found it. */
export interface ProblemTaskAnswer {
  readonly task: ProblemLink;
  readonly state: 'created' | 'existing';
}

export interface ProblemCategory {
  readonly rule: string;
  readonly kind: string;
  readonly section: string;
  readonly sonar: string;
  readonly severity: string;
  readonly count: number;
  readonly open: number;
  readonly closed: number;
  readonly breakdown?: { readonly unavailable: number; readonly stale: number };
  readonly label?: Readonly<Record<string, string>>;
}

/** `GET /api/problems?view=summary`: lightweight exact summary without `problems[]`. */
export interface ProblemSummary {
  readonly revision: string;
  readonly categories: readonly ProblemCategory[];
  readonly sections: Readonly<Record<string, number>>;
  readonly open: number;
  readonly closed: number;
  readonly dismissed: number;
  readonly notes: readonly { readonly message: string; readonly textKey?: string; readonly textArgs?: Record<string, string | number> }[];
}

/** `GET /api/problems?rule=...&offset=...&limit=...`: one page of an open group. */
export interface ProblemGroupPage {
  readonly revision: string;
  readonly rule: string;
  readonly section: string | null;
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly problems: readonly Problem[];
}

/** `GET /api/problems`: the open problems, grouped by rule. */
export interface ProblemListing {
  readonly problems: readonly Problem[];
  readonly categories: readonly ProblemCategory[];
  readonly sections: Readonly<Record<string, number>>;
  readonly open: number;
  readonly closed: number;
  readonly dismissed: number;
  readonly notes: readonly { readonly message: string; readonly textKey?: string; readonly textArgs?: Record<string, string | number> }[];
}

/** The sidebar's count, from `/api/problems?count=1`. */
export interface ProblemsCount {
  readonly revision?: string;
  readonly open: number;
  readonly closed: number;
  readonly dismissed: number;
  readonly sections: Readonly<Record<string, number>>;
}

/** One Markdown document the graph holds. */
export interface SourceDocument {
  readonly repo: string | null;
  readonly path: string;
  readonly title: string;
  readonly kind: string;
  readonly id: string | null;
}

export interface SourceRepository {
  readonly name: string | null;
  readonly present: boolean;
  readonly filled: boolean;
}

/** `GET /api/sources`: the product's documents and repositories. */
export interface SourcesAnswer {
  readonly documents: readonly SourceDocument[];
  readonly repositories: readonly SourceRepository[];
  readonly truncated: readonly { readonly repo: string | null; readonly shown: number; readonly total: number }[];
  readonly note?: string;
}

/** The product's fill state, as much as the fill page and its button read (`GET /api/status`). */
export interface FillStatusAnswer {
  readonly fill: { readonly state: string; readonly runPhase?: string; readonly runId?: string };
  readonly publication: 'pending' | 'published' | 'failed';
  readonly publicationMessage?: string;
  readonly product?: { readonly name: string; readonly id: string };
  readonly repositories?: readonly { readonly name: string; readonly filled: boolean }[];
  /** Whether a fill ever succeeded on this product. */
  readonly filled?: boolean;
  /** `no-manifest` when the product has no kinds manifest: a fill has nothing to read yet. */
  readonly manifest?: 'ok' | 'not-filled' | 'no-manifest';
  /** The manifest file the product reads, named on the home when it is absent. */
  readonly manifestFile?: string;
  /** The guide that writes a product's manifests. */
  readonly manifestGuide?: string;
  /** A repository's fill stopped before its last commit: the graph holds part of it. */
  readonly incomplete?: boolean;
}

/** One kind and plugin of a run: how much of it is done and in what state. */
export interface FillRunGroup {
  readonly kind: string;
  readonly group: string | null;
  readonly plugin: string;
  readonly done: number;
  readonly total: number;
  readonly state: string;
  /** The unit's reader-facing state from the server's one machine. */
  readonly phase: string;
}

/** One thing a run recorded, as the run's own sequence states it. */
export interface FillRunEvent {
  readonly seq: number;
  readonly at: string;
  readonly stage: string;
  readonly unitId: string;
  readonly type: string;
  readonly summary: string;
}

/** One step of an agent unit's exchange, as madarch recorded it (madarch-64o5.88). */
export interface AgentExchangeStepView {
  readonly at: string;
  readonly sessionUpdate: string;
  readonly kind: string;
  readonly title?: string;
  readonly tool?: string;
  readonly status?: string;
  readonly path?: string;
  readonly text?: string;
  readonly detail?: string;
  readonly bytes?: number;
  readonly cut?: boolean;
}

/** One file an agent unit opened through madarch's file callbacks. */
export interface AgentExchangeOpenView {
  readonly at: string;
  /** The file a read named through madarch's file callbacks; absent for a read through the graph's `graph_text`. */
  readonly repository?: string;
  readonly path?: string;
  /** The entity and field a `graph_text` read took; absent for a file callback read. */
  readonly graph?: { readonly kind: string; readonly key: string; readonly field: string; readonly label?: string };
  readonly line?: number;
  readonly limit?: number;
  readonly bytes: number;
}

/** One agent unit's whole exchange: what it was given, what it did, what it returned and what it cost. */
export interface AgentExchangeView {
  readonly run: string;
  readonly unit: string;
  readonly generation?: number;
  readonly attempt?: number;
  readonly agent: string;
  readonly model: string | null;
  readonly session: string | null;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
  readonly state: string;
  readonly given: {
    readonly prompt: string;
    readonly bytes: number;
    readonly cut: boolean;
    readonly task: unknown;
    readonly files: readonly string[];
    readonly filesTotal: number;
  };
  readonly steps: readonly AgentExchangeStepView[];
  readonly stepsDropped: number;
  readonly opened: readonly AgentExchangeOpenView[];
  readonly openedDropped: number;
  readonly returned: { readonly text: string; readonly bytes: number; readonly cut: boolean } | null;
  readonly usage: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cachedWriteTokens?: number;
    readonly cachedReadTokens?: number;
    readonly totalTokens?: number;
    readonly context?: { readonly used: number; readonly size: number };
    readonly turns: number;
    readonly reported: boolean;
  } | null;
  readonly stop: string | null;
  readonly failure: string | null;
}

/** One producer unit's own answer (madarch-64o5.106): what it concluded, the reason it stated, and how its turn ended. */
export interface FillRunOutcome {
  readonly unitId: string;
  readonly generation: number;
  readonly kind: string;
  readonly plugin: string;
  /** completed, unchanged, empty, inapplicable, abstained or failed. */
  readonly outcome: string;
  /** The facts the unit asserted. */
  readonly produced: number;
  /** The turn's own terminal state: complete, partial (it published what it could read) or inapplicable. */
  readonly end?: string;
  /** The places the turn could not read: an answer with a problem is no clean answer. */
  readonly problems?: number;
  readonly reason?: string;
  /**
   * The code of the engine's refusal the reason's sentence names, when it is one (ALX-3148): the page words the code in
   * the reader's language and keeps the sentence — with its local path and the closure's hash — in the technical layer.
   */
  readonly refusal?: { readonly code: string };
  /**
   * The run that produced this generation, where the run whose page shows it inherited the answer instead (ALX-3959): the
   * completion is that earlier run's own, and the row says so rather than passing it off as this run's finding.
   */
  readonly reused?: boolean;
  readonly producedIn?: string;
  /**
   * The producing run's own answer, where the alias above replaced it with the fill's bookkeeping «unchanged»: the row
   * states what that run said rather than this run's own alias (ALX-3959).
   */
  readonly answer?: string;
}

/**
 * What a blocked or skipped unit waits on (ADR 0042, U1): the unit the run's sentence names, the generation it checked (an
 * older record names none), and that producer's own completion when the run still holds exactly that one.
 */
export interface FillRunWait {
  /** A producer a dependant needs, a barrier's root, a failed child, or the unit whose failure left this one unstarted. */
  readonly cause: 'producer' | 'root' | 'child' | 'failed-unit' | 'missing-parent';
  readonly parentKind?: string;
  readonly parentKinds?: readonly string[];
  readonly unitId?: string;
  readonly generation?: number;
  readonly completion?: FillRunCompletion;
  /**
   * The questions the producer generation asked, read from its own attempts whatever run holds them (ALX-3959): an
   * inherited generation's question belongs to the earlier run, and this is the link a reader follows to answer it.
   */
  readonly questions?: readonly { readonly kind: string; readonly uid: string; readonly text: string; readonly answer: string | null }[];
}

/** The completion of the producer a waiting unit waits on, from the same run (ADR 0042, U1). */
export type FillRunCompletion = FillRunOutcome;

/** What one producer group of a run wrote, in entities of the kind it fills (madarch-64o5.106). */
export interface FillRunEntityCount {
  readonly plugin: string;
  readonly kind: string;
  readonly created: number;
  readonly updated: number;
}

/**
 * What a run itself wrote of one kind, in distinct entities (madarch-stm0.12): a vertex two producers both asserted is one
 * entity of the run, so the page's own total counts it once where the producer breakdown names it under each of them.
 */
export interface FillRunEntityKindTotal {
  readonly kind: string;
  readonly created: number;
  readonly updated: number;
}

/** A run's durable state, progress and aggregate counts. */
interface FillRunHeader {
  readonly runId: string;
  readonly state: string;
  /** The public run phase (queued, running, paused, succeeded, partial, failed, stopped). */
  readonly phase: string;
  readonly final: boolean;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** The run's own last movement, in milliseconds: the revision a pause, resume or partial press is made against. */
  readonly revision?: number;
  readonly tokenCap?: number;
  /** The spend a paused run pauses after next, and why it paused (the soft budget's own words) — absent when neither stands. */
  readonly pauseAfterTokens?: number;
  readonly pauseReason?: string;
  readonly finishedAt: string | null;
  readonly elapsedMs: number;
  readonly remainingMs: number | null;
  readonly selected: readonly string[] | null;
  readonly order: readonly string[] | null;
  readonly vertex: string | null;
  readonly groups: readonly FillRunGroup[];
  readonly publishedUnits: number;
  readonly publishedEntities: number;
  readonly publishedRelations: number;
}

/** A row of the fill history. */
export interface FillRunSummary extends FillRunHeader {
  readonly totalUnits: number;
  readonly failedUnits: number;
  readonly recordCount: number;
}

/** `GET /api/fill-runs/<id>`: the run's units, journal, usage and agent exchanges. */
export interface FillRunDetail extends FillRunHeader, FillStepProjection {
  /** The recorded failure of the run itself, including a refusal before any unit started. */
  readonly message?: string;
  readonly units: readonly {
    readonly unitId: string; readonly stage: string; readonly scope: string; readonly status: string; readonly phase: string; readonly skippedBecause?: string;
    readonly blockedBecause?: string;
    /** What this unit waits on (ADR 0042, U1), as the run recorded it. */
    readonly wait?: FillRunWait;
    readonly generation: number; readonly attempts: number;
  }[];
  readonly events: readonly FillRunEvent[];
  readonly records: number;
  /** What each producer answered, and what the run wrote in entities: read for the run's own page, absent in a listing. */
  readonly outcomes?: readonly FillRunOutcome[];
  readonly entities?: readonly FillRunEntityCount[];
  /**
   * The distinct entities the run wrote of each kind (madarch-stm0.12): its own total, which is not the sum of `entities`
   * because a vertex two producers asserted stands in both of their rows.
   */
  readonly entityTotals?: readonly FillRunEntityKindTotal[];
  readonly agentUsage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedWriteTokens: number;
    readonly cachedReadTokens: number;
    readonly totalTokens: number;
    readonly newTokens?: number | null;
    readonly cost?: readonly { readonly currency: string; readonly amount: number }[];
    readonly accuracy: 'reported' | 'estimated' | 'unknown';
    readonly incomplete: boolean;
    readonly stops?: readonly { readonly bound: 'tokens' | 'cost'; readonly scope: 'run' | 'plugin' | 'unit' }[];
  } | null;
  /** Each agent unit's exchange: filled for a run the page named, and empty in a listing. */
  readonly agentExchanges?: readonly AgentExchangeView[];
  /** The run's trace as its run view states it: its wall time and the time each step took (madarch-64o5.88). */
  readonly summary?: {
    readonly wallMs: number;
    readonly steps: readonly { readonly step: string; readonly wallMs: number }[];
  };
  /** Whether the run's trace file has been sealed with its closing summary (false while the worker is still flushing it). */
  readonly traceSealed?: boolean;
  /**
   * The questions the run's own agent attempts opened (ALX-3472): the agent's own words, the question's kind and id —
   * which together address its page — and the person's answer once one stands.
   */
  readonly questions?: readonly {
    readonly kind: string;
    readonly uid: string;
    readonly text: string;
    readonly answer: string | null;
    readonly unit: string;
  }[];
}

// ---- the client -------------------------------------------------------------------------------------------------

export interface AuthoredConflict {
  readonly field: string;
  readonly current: unknown;
  readonly author: string;
}

export class CommandError extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number, readonly field?: string, readonly conflict?: AuthoredConflict) {
    super(message);
  }
}

export const PUBLICATION_PENDING_CODE = 'publication-pending';
export const PUBLICATION_FAILED_CODE = 'publication-failed';
const STALE_STATUS_CODE = 'stale-status';
const STALE_READ_CODE = 'stale-read';

/** Whether a failed read or press could not reach the server at all, rather than being refused by it. */
export function isOffline(error: unknown): boolean {
  return error instanceof CommandError && error.code === 'offline';
}

/** Whether a failed request was blocked by an ongoing catalogue publication. */
export function isPublicationPending(error: unknown): boolean {
  return error instanceof CommandError && error.code === PUBLICATION_PENDING_CODE;
}

/** Whether a failed request was blocked by a failed catalogue publication. */
export function isPublicationFailed(error: unknown): boolean {
  return error instanceof CommandError && error.code === PUBLICATION_FAILED_CODE;
}

function isStaleRead(error: unknown): boolean {
  return error instanceof CommandError && (error.code === STALE_STATUS_CODE || error.code === STALE_READ_CODE);
}

/** Parses `{ publication: 'pending' | 'failed', message }` from a 503 response body, if present. */
export async function publicationOf(response: Response): Promise<PublicationState | undefined> {
  try {
    const body = (await response.json()) as { publication?: unknown; message?: unknown };
    if (body.publication !== 'pending' && body.publication !== 'failed') return undefined;
    return { status: body.publication, message: typeof body.message === 'string' ? body.message : null };
  } catch {
    return undefined;
  }
}

/** Parses `Retry-After` (seconds or HTTP-date) in milliseconds when the header is present. */
function isAsciiDigits(text: string): boolean {
  if (text.length === 0) return false;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

export function retryAfterMsOf(response: Response): number | undefined {
  const raw = response.headers?.get('retry-after')?.trim();
  if (raw === undefined || raw === '') return undefined;
  if (isAsciiDigits(raw)) return Math.max(0, Number(raw) * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** Builds a structured CommandError for a 503 publication refusal. */
export function publicationError(publication: PublicationState): CommandError {
  const fallback = i18n.t(publication.status === 'pending' ? 'knowledge.publishing' : 'knowledge.publishingFailed', { message: '' });
  return new CommandError(
    publication.message ?? fallback,
    publication.status === 'pending' ? PUBLICATION_PENDING_CODE : PUBLICATION_FAILED_CODE,
    503,
  );
}

/** The reader's one calm line for a server that cannot be reached; a press that fails shows it instead of a request's words. */
export const offlineWords = (): string => i18n.t('connection.offline');

/**
 * Whether a body is madarch's own refusal of one read that met its deadline (HTTP 504 with code TIMEOUT), not a proxy's
 * 502/504 when the server behind it is gone. The server answers with its JSON envelope and this code; a proxy answers
 * without it, so the link is what failed there (ALX-4528).
 */
export function isReadTimeoutRefusal(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false;
  const held = body as { code?: unknown; error?: { code?: unknown } };
  return held.code === 'TIMEOUT' || held.error?.code === 'TIMEOUT';
}

/** The structured error for madarch's own read-timeout refusal, or undefined for a response that carries none. */
export function timeoutErrorOf(body: unknown, status: number): CommandError | undefined {
  return isReadTimeoutRefusal(body) ? errorOf(body, status) : undefined;
}

/** Reads a 502/504 response's body for madarch's read-timeout refusal; a proxy's body without it answers undefined. */
export async function timeoutRefusalOf(response: Response): Promise<CommandError | undefined> {
  try {
    return timeoutErrorOf(await response.json(), response.status);
  } catch {
    return undefined;
  }
}

function errorOf(body: unknown, status: number): CommandError {
  if (body !== null && typeof body === 'object') {
    const { message, error } = body as { message?: unknown; error?: { message?: unknown; code?: unknown; path?: unknown; field?: unknown; conflict?: Partial<AuthoredConflict> } };
    const refusal = graphRefusalMessage(error);
    if (refusal !== undefined) {
      const [, root, name] = typeof error?.path === 'string' ? error.path.split('/') : [];
      const field = root === 'values' ? name?.replaceAll('~1', '/').replaceAll('~0', '~') : undefined;
      return new CommandError(refusal, 'SCHEMA_INVALID', status, field);
    }
    if (typeof error?.message === 'string') {
      const [, root, name] = typeof error.path === 'string' ? error.path.split('/') : [];
      const field = typeof error.field === 'string' ? error.field : root === 'values' ? name?.replaceAll('~1', '/').replaceAll('~0', '~') : undefined;
      const code = typeof error.code === 'string' ? error.code : undefined;
      const conflict = error.conflict;
      const words = code === 'INTERNAL' ? i18n.t('connection.operationFailed') : error.message;
      return new CommandError(words, code, status, field, typeof conflict?.field === 'string' && typeof conflict.author === 'string'
        ? { field: conflict.field, author: conflict.author, current: conflict.current }
        : undefined);
    }
    if (typeof message === 'string') return new CommandError(message, undefined, status);
  }
  return new CommandError(`the server answered ${String(status)}`, undefined, status);
}

/** How many changes the tab's stream has seen; a read is fresh only at the count it answered under. */
let changes = 0;

const statusExemptPath = (path: string): boolean =>
  path === '/api/product' || path.startsWith('/api/product?') || path === '/api/status' || path.startsWith('/api/status?');

export async function command<T>(
  base: string,
  path: string,
  init: RequestInit = {},
  options?: { readonly deferOnline?: boolean },
): Promise<T> {
  const exempt = statusExemptPath(path);
  const reading = init.method === undefined || init.method === 'GET';
  const currentPub = connectionState().publication;
  if (!exempt && reading && currentPub !== null) {
    throw publicationError(currentPub);
  }
  const startedEpoch = currentPublicationEpoch();
  let response: Response;
  try {
    response = await withSpan('net.fetch', { 'http.method': init.method ?? 'GET', 'http.url': `${base}${path}` }, async (span) => {
      const answer = await fetch(`${base}${path}`, {
        credentials: 'same-origin',
        ...init,
        headers: { accept: 'application/json', ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...browserCsrfHeader(), ...init.headers },
      });
      span.setAttribute('http.status', answer.status);
      return answer;
    });
  } catch (failure) {
    // A read the app itself abandoned (its component left) says nothing about the server.
    if (init.signal?.aborted === true) throw failure;
    reportOffline();
    throw new CommandError(offlineWords(), 'offline');
  }
  init.signal?.throwIfAborted();
  if (response.status === 503) {
    const publication = await publicationOf(response);
    init.signal?.throwIfAborted();
    if (publication !== undefined) {
      reportPublication(publication, retryAfterMsOf(response), startedEpoch);
      throw publicationError(publication);
    }
    reportOffline('starting');
    throw new CommandError(offlineWords(), 'offline');
  }
  if (response.status === 502 || response.status === 504) {
    let timeout: CommandError | undefined;
    try {
      timeout = timeoutErrorOf(await response.json(), response.status);
    } catch (failure) {
      if (init.signal?.aborted) throw failure;
    }
    init.signal?.throwIfAborted();
    if (timeout === undefined) {
      reportOffline();
      throw new CommandError(offlineWords(), 'offline');
    }
    if (!exempt && reading && startedEpoch !== currentPublicationEpoch()) {
      throw new CommandError('stale response from an earlier catalogue epoch', STALE_READ_CODE);
    }
    if (options?.deferOnline !== true) reportOnline();
    throw timeout;
  }
  let body: unknown;
  if (response.status !== 204) {
    try {
      body = await response.json();
    } catch (failure) {
      if (init.signal?.aborted) throw failure;
      if (response.ok) {
        reportOffline();
        throw new CommandError(offlineWords(), 'offline');
      }
    }
  }
  init.signal?.throwIfAborted();
  if (!exempt && reading && startedEpoch !== currentPublicationEpoch()) {
    throw new CommandError('stale response from an earlier catalogue epoch', STALE_READ_CODE);
  }
  if (options?.deferOnline !== true) reportOnline();
  if (!response.ok) throw errorOf(body, response.status);
  return body as T;
}

const searchString = (params: Record<string, string | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, value);
  return search.size === 0 ? '' : `?${search.toString()}`;
};

/** The original request, or the public kinds in the dependency order of an older run without it. */
export function planKindsOf(run: Pick<FillRunDetail, 'selected' | 'order'> | null | undefined): readonly string[] {
  const selected = run?.selected;
  if (selected != null && selected.length > 0) return selected;
  return run?.order?.filter((kind) => !kind.startsWith('system.')) ?? [];
}

/**
 * What a press names beside its kinds: who runs it, the bounds it takes and whether only plugins run. The plan's digest
 * covers all of it, so a preview and the press it confirms must name the same thing (ALX-4105).
 */
export interface FillPressSettings {
  readonly selected: readonly string[];
  readonly pluginsOnly?: boolean;
  readonly agent?: string | null;
  readonly model?: string | null;
  readonly reasoning?: string | null;
  readonly tokenCap?: number | null;
  readonly retries?: number | null;
}

/** The plan of one press of these kinds (`POST /api/fill-plans`): producers, agent fields and abnormal errors. */
export function readFillPlan(base: string, selected: readonly string[], signal?: AbortSignal, press: Omit<FillPressSettings, 'selected'> = {}): Promise<FillPlanAnswer> {
  return command<FillPlanAnswer>(base, '/api/fill-plans', { method: 'POST', body: JSON.stringify({ selected, ...press }), ...(signal === undefined ? {} : { signal }) });
}

/** The guarded authored command. Existing entities always carry the revision the reader opened. */
export function writeAuthored(base: string, kind: string, action:
  | { readonly method: 'POST'; readonly values: Readonly<Record<string, unknown>>; readonly keyEdges?: Readonly<Record<string, string>> }
  | { readonly method: 'PATCH'; readonly uid: string; readonly revision: string; readonly values: Readonly<Record<string, unknown>> }
  | { readonly method: 'DELETE'; readonly uid: string; readonly revision: string },
): Promise<{ readonly entity: { readonly uid: string } }> {
  return command(base, 'uid' in action ? `/api/entities/${encodeURIComponent(action.uid)}` : '/api/entities', {
    method: action.method,
    ...('revision' in action ? { headers: { 'if-match': `"${action.revision}"` } } : {}),
    body: JSON.stringify({ kind, ...('values' in action ? { values: action.values } : {}), ...('keyEdges' in action ? { keyEdges: action.keyEdges } : {}) }),
  });
}

/** `GET /api/product`: the product's identity, read from its manifest alone. */
export const readProduct = (base: string, signal?: AbortSignal): Promise<{ readonly id: string; readonly name: string; readonly folder?: string }> => command(base, '/api/product', signal === undefined ? {} : { signal });

/** The agents the reader may pick, and the one the product saved. */
export const readAgents = (base: string, signal?: AbortSignal): Promise<AgentsAnswer> => command<AgentsAnswer>(base, '/api/agents', signal === undefined ? {} : { signal });

/** The models the chosen agent reports; asking starts its adapter on this machine. `fresh` asks it again. */
export const readAgentChoices = (base: string, agent: string, signal?: AbortSignal, fresh = false): Promise<AgentChoicesAnswer> =>
  command<AgentChoicesAnswer>(base, `/api/agent-choices${searchString({ agent, ...(fresh ? { fresh: '1' } : {}) })}`, signal === undefined ? {} : { signal });

/** Saves the agent that writes this product's pages; `install` is the yes to fetching an adapter that is not here. */
export const chooseAgent = (base: string, agent: string | null, install = false): Promise<{ chosen: { id: string; label: string } | null }> =>
  command(base, '/api/agent', { method: 'POST', body: JSON.stringify({ agent, install }) });

/** Assigns one model role to an agent, or removes it with null. */
export const chooseModelRole = (base: string, role: string, agent: string | null, options: { readonly model?: string | null; readonly reasoning?: string | null; readonly install?: boolean } = {}): Promise<{ roles: ModelRoleView }> =>
  command(base, '/api/model-role', { method: 'POST', body: JSON.stringify({ role, agent, ...options }) });

/** `GET /api/product-settings`: the product's settings on this machine. */
export const readProductSettings = (base: string, signal?: AbortSignal): Promise<ProductSettingsAnswer> => command(base, '/api/product-settings', signal === undefined ? {} : { signal });

/** Saves the settings the retained route takes: the pages' language, the agent's model and reasoning, the editorial bound,
 * the optional pause, and the two bounds a preparation starts from (ALX-3946). */
export const saveProductSettings = (base: string, change: { readonly language?: string; readonly model?: string | null; readonly reasoning?: string | null; readonly editorialRequestsPerPage?: number; readonly pauseAfterTokens?: number | null; readonly tokenCap?: number | null; readonly retries?: number | null }): Promise<ProductSettingsAnswer> =>
  command(base, '/api/product-settings', { method: 'POST', body: JSON.stringify(change) });

/** `GET /api/settings`: the reader's own role on this machine. */
export const readReaderSettings = (base: string, signal?: AbortSignal): Promise<ReaderSettingsAnswer> => command(base, '/api/settings', signal === undefined ? {} : { signal });

/** Keeps the reader's role on this machine. */
export const saveReaderRole = (base: string, role: string): Promise<ReaderSettingsAnswer> => command(base, '/api/settings', { method: 'POST', body: JSON.stringify({ role }) });

/** Keeps this machine's answer about running plugins without isolation. */
export const saveReaderIsolation = (base: string, unconfined: boolean): Promise<ReaderSettingsAnswer> => command(base, '/api/settings', { method: 'POST', body: JSON.stringify({ pluginsUnconfined: unconfined }) });

/** `GET /api/problems?view=summary` or `GET /api/problems?rule=...&offset=...&limit=...`. */
export function readProblems(base: string, signal?: AbortSignal): Promise<ProblemSummary>;
export function readProblems(
  base: string,
  query: { readonly rule: string; readonly offset: number; readonly limit: number; readonly section?: string; readonly kind?: 'unavailable' | 'stale' },
  signal?: AbortSignal,
): Promise<ProblemGroupPage>;
export function readProblems(
  base: string,
  queryOrSignal?: AbortSignal | { readonly rule: string; readonly offset: number; readonly limit: number; readonly section?: string; readonly kind?: 'unavailable' | 'stale' },
  maybeSignal?: AbortSignal,
): Promise<ProblemSummary | ProblemGroupPage> {
  if (queryOrSignal === undefined || queryOrSignal instanceof AbortSignal) {
    return command<ProblemSummary>(base, '/api/problems?view=summary', queryOrSignal === undefined ? {} : { signal: queryOrSignal });
  }
  return command<ProblemGroupPage>(base, `/api/problems${searchString({
    rule: queryOrSignal.rule,
    offset: String(queryOrSignal.offset),
    limit: String(queryOrSignal.limit),
    section: queryOrSignal.section,
    kind: queryOrSignal.kind,
  })}`, maybeSignal === undefined ? {} : { signal: maybeSignal });
}

/** Shared lightweight summary for sidebar badge and overview (`GET /api/problems?view=summary`). */
export const readProblemsCount = (base: string, signal?: AbortSignal): Promise<ProblemSummary> =>
  command<ProblemSummary>(base, '/api/problems?view=summary', signal === undefined ? {} : { signal });

/** Records that a problem is not one, in the product's repository. */
export const dismissProblem = (base: string, id: string, reason: string): Promise<unknown> => command(base, '/api/problem-dismiss', { method: 'POST', body: JSON.stringify({ id, reason }) });

/** Presses «Создать задачу»: the task the problem has, made now or found from an earlier press. */
export const makeProblemTask = (base: string, id: string): Promise<ProblemTaskAnswer> => command<ProblemTaskAnswer>(base, '/api/problem-task', { method: 'POST', body: JSON.stringify({ id }) });

/** `GET /api/sources`: the product's Markdown documents and repositories. */
export const readSources = (base: string, signal?: AbortSignal): Promise<SourcesAnswer> => command(base, '/api/sources', signal === undefined ? {} : { signal });

/** The product's own fill state, for the page's lock and the top bar's button. */
export async function readFillStatus(base: string, signal?: AbortSignal): Promise<FillStatusAnswer> {
  const startedEpoch = currentPublicationEpoch();
  const answer = await command<FillStatusAnswer>(base, '/api/status', { cache: 'no-store', ...(signal === undefined ? {} : { signal }) }, { deferOnline: true });
  if (answer.publication === 'pending' || answer.publication === 'failed') {
    reportPublication({ status: answer.publication, message: answer.publicationMessage ?? null }, undefined, startedEpoch);
  } else if (answer.publication === 'published') {
    if (!confirmPublicationPublished(startedEpoch)) {
      throw new CommandError('stale status response', STALE_STATUS_CODE);
    }
  }
  reportOnline();
  return answer;
}

/** The past runs, newest first. */
export const readFillRuns = (base: string, signal?: AbortSignal): Promise<{ runs: readonly FillRunSummary[] }> => command(base, '/api/fill-runs', signal === undefined ? {} : { signal });

/** One run, by its id. */
export const readFillRun = (base: string, runId: string, signal?: AbortSignal): Promise<{ run: FillRunDetail }> => command(base, `/api/fill-runs/${encodeURIComponent(runId)}`, signal === undefined ? {} : { signal });

/** Starts the fill of the kinds checked: their dependencies and order are the server's. `retries` is the retries per unit
 * generation the press names and is left out when the engine's own number stands (ALX-3946). `planDigest` is the plan the
 * person looked at, and a press whose plan moved is refused instead of run (ALX-4105). */
export const startFillSelection = (base: string, selection: FillPressSettings & { readonly planDigest: string }): Promise<{ runId: string; order: readonly string[] }> =>
  command(base, '/api/fill-runs', { method: 'POST', body: JSON.stringify(selection) });

/** A person's «Пауза». */
export const pauseFillRun = (base: string, runId: string): Promise<unknown> => command(base, `/api/fill-runs/${encodeURIComponent(runId)}/pause`, { method: 'POST', body: '{}' });

/** A person's «Остановить», after the second press that confirms it. */
export const stopFillRun = (base: string, runId: string): Promise<unknown> => command(base, `/api/fill-runs/${encodeURIComponent(runId)}/stop`, { method: 'POST', body: JSON.stringify({ confirm: true }) });

/** A person's «Добавить бюджет и продолжить»: the same paused run continues under a bound above what it has spent. */
export const resumeFillRun = (base: string, runId: string, asked: { readonly addTokens: number; readonly revision?: number }): Promise<{ readonly runId: string; readonly afterTokens: number | null; readonly applied: boolean }> =>
  command(base, `/api/fill-runs/${encodeURIComponent(runId)}/resume`, { method: 'POST', body: JSON.stringify(asked) });

/** A person's «Завершить с тем, что собрано»: the same paused run ends as partial, keeping everything it published. */
export const finishFillRunPartial = (base: string, runId: string): Promise<{ readonly runId: string; readonly state: string; readonly skipped: readonly string[] }> =>
  command(base, `/api/fill-runs/${encodeURIComponent(runId)}/finish-partial`, { method: 'POST', body: '{}' });

/** The product's one change stream, for a page that stays open while a fill runs. */
export const eventsAddress = (base: string): string => `${base}/api/events`;

// ---- the reads a component uses -----------------------------------------------------------------------------------

/** The scopes a committed change moves (ALX-2181): the published catalogue, the product's facts, the fill's runs. */
export type ChangeScope = 'catalogue' | 'fact' | 'run';

/**
 * One notice the product's change stream carries: its revision, the scopes that moved with the revision each now stands
 * at, and, for a unit publication, the kinds and facts it changed.
 */
export interface ChangeNotice {
  readonly revision: string;
  readonly kinds?: readonly string[];
  readonly facts?: number;
  readonly structure?: boolean;
  readonly catalogue?: string;
  readonly fact?: string;
  readonly run?: string;
  /** The scopes this notice moved, against what this tab last read. A reader reloads only what they cover. */
  readonly moved?: readonly ChangeScope[];
}

/**
 * The kinds a page's answer holds: every entity kind its data names. A notice that moved other kinds moved nothing the
 * page draws (ALX-3461): the ERD of a database is not composed again because a file changed, and a page whose answer
 * names no kind is read conservatively by the caller.
 */
export function kindsOnPage(data: unknown): ReadonlySet<string> {
  const kinds = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [name, one] of Object.entries(value as Record<string, unknown>)) {
      if (name === 'kind' && typeof one === 'string' && one !== '') kinds.add(one);
      else walk(one);
    }
  };
  walk(data);
  return kinds;
}

/** What one command read holds: its answer, the message of a failed read, and the way to read it again. */
export interface CommandRead<T> {
  readonly data: T | null;
  readonly error: string | null;
  readonly busy: boolean;
  readonly reload: () => void;
}

/**
 * The reads a page asks for, shared by every component that asks the same one (madarch-64o5.85): one entry per key holds
 * the answer, the failure, the request under way and the components listening. Two components that read the problems
 * count read it once; a page that opens again over unchanged data reuses its answer, and the product's one change stream
 * is what makes it read again. A read abandoned by its last listener is aborted, and its answer stays for the next page
 * that asks.
 */
interface ReadEntry {
  readonly key: string;
  data: unknown;
  error: string | null;
  publicationFailed: boolean;
  busy: boolean;
  /** Whether `data` is an answer (true) or the entry still holds nothing. */
  hasAnswer: boolean;
  /** The change count the answer was read at, so a page can tell an unchanged product from a moved one. */
  changeCount: number;
  /** The recovery count the answer was read under, so a return from offline always reads again. */
  generation: number;
  /** A page's own answer goes stale when its last reader leaves: the next page reads it again. */
  stale: boolean;
  /** A read asked for while one is in flight: one repeat follows it, never a second request beside it. */
  dirty: boolean;
  readonly listeners: Set<() => void>;
  loader: ((signal: AbortSignal) => Promise<unknown>) | null;
  controller: AbortController | null;
}

const STATUS_EXEMPT_KEYS = new Set(['frame-identity', 'fill-status']);
const readEntries = new Map<string, ReadEntry>();
const queuedReloads = new Set<ReadEntry>();
const refreshListeners = new Set<() => void>();

/** Shared frame readiness gate for catalogue-dependent reads inside `PageView`. */
export const CommandReadGateContext = createContext(true);

function canStartEntry(entry: ReadEntry): boolean {
  if (STATUS_EXEMPT_KEYS.has(entry.key)) return !connectionState().offline;
  return isCatalogueGateOpen();
}

function subscribeRefreshFailure(listener: () => void): () => void {
  refreshListeners.add(listener);
  return () => { refreshListeners.delete(listener); };
}

/** A problems read that timed out stays beside its own badge and section, never as the frame's refresh banner. */
const LOCAL_FAILURE_KEYS = new Set(['problems-summary']);

function hasRefreshFailure(): boolean {
  for (const entry of readEntries.values()) {
    if (entry.listeners.size > 0 && entry.hasAnswer && entry.error !== null && !entry.publicationFailed && !LOCAL_FAILURE_KEYS.has(entry.key)) return true;
  }
  return false;
}

/** The frame's banner reports a failed refresh while the command component keeps its last answer. */
export function useCommandRefreshFailure(): boolean {
  return useSyncExternalStore(subscribeRefreshFailure, hasRefreshFailure);
}

function entryFor(key: string): ReadEntry {
  let entry = readEntries.get(key);
  if (entry === undefined) {
    entry = { key, data: null, error: null, publicationFailed: false, busy: false, hasAnswer: false, changeCount: -1, generation: connectionGeneration(), stale: true, dirty: false, listeners: new Set(), loader: null, controller: null };
    readEntries.set(key, entry);
  }
  return entry;
}

function announceRefreshFailure(): void {
  for (const listener of refreshListeners) listener();
}

function announce(entry: ReadEntry): void {
  for (const listener of entry.listeners) listener();
  announceRefreshFailure();
}

onPublicationGateClosed(() => {
  for (const entry of readEntries.values()) {
    if (STATUS_EXEMPT_KEYS.has(entry.key)) continue;
    queuedReloads.delete(entry);
    entry.dirty = false;
    entry.stale = true;
    entry.controller?.abort();
  }
});

/** Refreshes the shared `fill-status` entry during offline recovery before releasing catalogue reads. */
export async function refreshFillStatus(base: string): Promise<void> {
  const entry = entryFor('fill-status');
  if (entry.controller !== null) {
    entry.controller.abort();
    entry.controller = null;
  }
  const controller = new AbortController();
  entry.controller = controller;
  entry.busy = true;
  entry.dirty = false;
  announce(entry);
  try {
    const answer = await readFillStatus(base, controller.signal);
    if (entry.controller !== controller) return;
    entry.controller = null;
    entry.data = answer;
    entry.hasAnswer = true;
    entry.changeCount = changes;
    entry.generation = connectionGeneration();
    entry.stale = false;
    entry.error = null;
    entry.publicationFailed = false;
    entry.busy = false;
    announce(entry);
  } catch (failure) {
    if (entry.controller !== controller) return;
    entry.controller = null;
    entry.busy = false;
    if (!controller.signal.aborted) {
      entry.stale = true;
      entry.error = isOffline(failure) || isStaleRead(failure) ? null : failure instanceof Error ? failure.message : String(failure);
      entry.publicationFailed = false;
      announce(entry);
    }
    throw failure;
  }
}

const PROBLEMS_KEY = 'problems';
const PROBLEMS_COUNT_KEY = 'problems-count';

function syncProblemsCountFromListing(countEntry: ReadEntry, listingEntry: ReadEntry, answer: unknown, answeredAt: number): boolean {
  if (answer === null || typeof answer !== 'object') return false;
  const listing = answer as Partial<ProblemListing>;
  if (typeof listing.open !== 'number' || typeof listing.closed !== 'number' || typeof listing.dismissed !== 'number' || listing.sections === undefined) {
    return false;
  }
  // Abort and detach any earlier ?count=1 request so a late response cannot overwrite the newer full listing summary.
  if (countEntry.controller !== null) {
    countEntry.controller.abort();
    countEntry.controller = null;
  }
  countEntry.dirty = false;
  countEntry.data = { open: listing.open, closed: listing.closed, dismissed: listing.dismissed, sections: listing.sections } satisfies ProblemsCount;
  countEntry.hasAnswer = true;
  countEntry.changeCount = answeredAt;
  countEntry.generation = listingEntry.generation;
  countEntry.stale = false;
  countEntry.error = null;
  countEntry.publicationFailed = false;
  countEntry.busy = false;
  announce(countEntry);
  return true;
}

function start(entry: ReadEntry): void {
  if (!canStartEntry(entry)) {
    if (!STATUS_EXEMPT_KEYS.has(entry.key)) entry.stale = true;
    return;
  }
  if (entry === readEntries.get(PROBLEMS_COUNT_KEY)) {
    const problemsEntry = readEntries.get(PROBLEMS_KEY);
    if (problemsEntry !== undefined && problemsEntry.listeners.size > 0) {
      if (entry.controller !== null) {
        entry.controller.abort();
        entry.controller = null;
      }
      entry.dirty = false;
      if (problemsEntry.controller === null) {
        if (problemsEntry.hasAnswer && !problemsEntry.stale && problemsEntry.changeCount === changes && problemsEntry.error === null
          && syncProblemsCountFromListing(entry, problemsEntry, problemsEntry.data, problemsEntry.changeCount)) {
          return;
        }
        if (problemsEntry.loader !== null && canStartEntry(problemsEntry)) {
          start(problemsEntry);
          return;
        }
      }
      entry.busy = problemsEntry.busy || problemsEntry.controller !== null;
      announce(entry);
      return;
    }
  }
  if (entry.loader === null) return;
  // One read at a time per key (ALX-2181): a read asked for while one stands is one repeat behind it, never a second
  // request beside it and never a request the older answer can overtake.
  if (entry.controller !== null) { entry.dirty = true; return; }
  if (entry === readEntries.get(PROBLEMS_KEY)) {
    const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
    if (countEntry !== undefined) {
      if (countEntry.controller !== null) {
        countEntry.controller.abort();
        countEntry.controller = null;
      }
      countEntry.dirty = false;
      countEntry.busy = true;
      announce(countEntry);
    }
  }
  entry.dirty = false;
  const controller = new AbortController();
  entry.controller = controller;
  entry.busy = true;
  if (!entry.hasAnswer) entry.error = null;
  announce(entry);
  const loader = entry.loader;
  const answeredAt = changes;
  const startedGateEpoch = currentPublicationEpoch();
  const isExempt = STATUS_EXEMPT_KEYS.has(entry.key);
  /** The read ends: a repeat that was asked for while it stood starts now, once. */
  const settled = (): void => {
    entry.controller = null;
    announce(entry);
    if (entry.dirty && entry.listeners.size > 0) {
      if (canStartEntry(entry)) { start(entry); return; }
      entry.stale = true;
    }
    entry.dirty = false;
  };
  loader(controller.signal).then(
    (answer) => {
      if (entry.controller !== controller) return;
      if (!isExempt && startedGateEpoch !== currentPublicationEpoch()) {
        entry.busy = false;
        entry.stale = true;
        if (entry === readEntries.get(PROBLEMS_KEY)) {
          const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
          if (countEntry !== undefined && countEntry.controller === null) {
            countEntry.busy = false;
            countEntry.stale = true;
            announce(countEntry);
          }
        }
        settled();
        return;
      }
      entry.data = answer;
      entry.hasAnswer = true;
      entry.changeCount = answeredAt;
      entry.generation = connectionGeneration();
      entry.stale = false;
      entry.error = null;
      entry.publicationFailed = false;
      entry.busy = false;
      if (entry === readEntries.get(PROBLEMS_KEY)) {
        const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
        if (countEntry !== undefined) syncProblemsCountFromListing(countEntry, entry, answer, answeredAt);
      }
      settled();
    },
    (failure: unknown) => {
      if (entry.controller !== controller) return;
      entry.busy = false;
      if (controller.signal.aborted && !isPublicationFailed(failure)) {
        entry.dirty = false;
        if (entry === readEntries.get(PROBLEMS_KEY)) {
          const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
          if (countEntry !== undefined && countEntry.controller === null) { countEntry.busy = false; announce(countEntry); }
        }
        settled();
        return;
      }
      // The frame already says the server cannot be reached or publication is pending: a page does not repeat it in a request's words.
      entry.stale = true;
      entry.publicationFailed = isPublicationFailed(failure);
      entry.error = isOffline(failure) || isPublicationPending(failure) || isStaleRead(failure)
        ? null
        : failure instanceof Error ? failure.message : String(failure);
      if (entry === readEntries.get(PROBLEMS_KEY)) {
        const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
        if (countEntry !== undefined && countEntry.controller === null) {
          countEntry.busy = false;
          countEntry.stale = true;
          countEntry.publicationFailed = entry.publicationFailed;
          if (!countEntry.hasAnswer) countEntry.error = entry.error;
          announce(countEntry);
        }
      }
      settled();
    },
  );
}

/** One reload for every component that pressed in the same turn: they share the request, not one each. */
function requestReload(entry: ReadEntry): void {
  const problemsEntry = entry === readEntries.get(PROBLEMS_COUNT_KEY) ? readEntries.get(PROBLEMS_KEY) : undefined;
  const target = problemsEntry !== undefined && problemsEntry.listeners.size > 0 ? problemsEntry : entry;
  if (queuedReloads.has(target)) return;
  queuedReloads.add(target);
  queueMicrotask(() => {
    queuedReloads.delete(target);
    if (target.listeners.size > 0) {
      if (canStartEntry(target)) start(target);
      else if (!STATUS_EXEMPT_KEYS.has(target.key)) target.stale = true;
    }
  });
}

/**
 * One command read, shared by its key. A mount reads when the entry holds nothing, when the product changed since the
 * answer, or when the server has returned since; otherwise it shows the answer already held. `reload` reads again, and
 * components that press it together make one request.
 */
export function useCommandRead<T>(key: string, load: (signal: AbortSignal) => Promise<T>, enabled = true, allowed = true): CommandRead<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; busy: boolean }>({ data: null, error: null, busy: enabled });
  const loader = useRef(load);
  loader.current = load;
  const held = useRef<ReadEntry | null>(null);
  const connection = useConnection();
  const contextAllowed = useContext(CommandReadGateContext);
  const isExempt = STATUS_EXEMPT_KEYS.has(key);
  const gateOpen = isExempt
    ? !connection.offline
    : (!connection.offline && connection.publication === null && !connection.statusStale && allowed && contextAllowed);
  const gateOpenRef = useRef(gateOpen);
  gateOpenRef.current = gateOpen;
  useEffect(() => {
    if (!enabled) {
      held.current = null;
      setState({ data: null, error: null, busy: false });
      return;
    }
    const entry = entryFor(key);
    held.current = entry;
    entry.loader = loader.current;
    const update = (): void => setState({ data: entry.data as T | null, error: entry.hasAnswer ? null : entry.error, busy: entry.busy });
    entry.listeners.add(update);
    update();
    announceRefreshFailure();
    return () => {
      if (held.current === entry) held.current = null;
      entry.listeners.delete(update);
      if (entry.listeners.size === 0) {
        entry.controller?.abort();
        entry.controller = null;
        entry.dirty = false;
        entry.busy = false;
        entry.stale = true;
        if (entry === readEntries.get(PROBLEMS_KEY)) {
          const countEntry = readEntries.get(PROBLEMS_COUNT_KEY);
          if (countEntry !== undefined && countEntry.listeners.size > 0 && countEntry.controller === null) {
            countEntry.busy = false;
            if ((countEntry.stale || !countEntry.hasAnswer) && canStartEntry(countEntry)) start(countEntry);
            else announce(countEntry);
          }
        }
        forgetReadsWhenIdle();
        announceRefreshFailure();
      }
    };
  }, [key, enabled]);
  useEffect(() => {
    if (!enabled || !gateOpen) return;
    const entry = held.current;
    if (entry === null) return;
    const returned = connection.generation !== entry.generation;
    entry.generation = connection.generation;
    const fresh = entry.hasAnswer && !entry.stale && entry.changeCount === changes && !returned;
    if (returned || (!entry.busy && !fresh)) start(entry);
  }, [key, enabled, gateOpen, connection.generation]);
  const lastRecovery = useRef(connection.recovery);
  useEffect(() => {
    if (!enabled || !gateOpen) return;
    if (lastRecovery.current === connection.recovery) return;
    lastRecovery.current = connection.recovery;
    const entry = held.current;
    if (entry !== null && !entry.busy && entry.stale) requestReload(entry);
  }, [enabled, gateOpen, connection.recovery]);
  // A read that starts later — a change notice, or a reload a page asks for — asks with the loader of the last render, so a
  // reader whose loader closes over what the page now shows re-reads with what the person sees and not with what stood
  // there when the key last changed (ALX-4105).
  useEffect(() => {
    if (held.current !== null) held.current.loader = loader.current;
  });
  const reload = useCallback(() => {
    const entry = held.current;
    if (entry === null) return;
    if (gateOpenRef.current && canStartEntry(entry)) requestReload(entry);
    else if (!STATUS_EXEMPT_KEYS.has(entry.key)) entry.stale = true;
  }, []);
  return { data: state.data, error: state.error, busy: state.busy, reload };
}

// ---- the product's one change stream ------------------------------------------------------------------------------

interface SharedStream {
  source: EventSource;
  readonly listeners: Set<(notice: ChangeNotice) => void>;
  readonly opening: Set<() => void>;
  reconnecting: boolean;
  /** The last revision this tab read; a reconnect's opening revision is a change only if it moved. */
  seenRevision: string | undefined;
  /** The revision each scope stood at when this tab last read it (ALX-2181): a reconnect compares against these. */
  readonly scopes: Partial<Record<ChangeScope, string>>;
}

const changeStreams = new Map<string, SharedStream>();

const CHANGE_SCOPE_NAMES: readonly ChangeScope[] = ['catalogue', 'fact', 'run'];

/** The scopes a notice names a revision for. */
function scopesIn(notice: ChangeNotice): ChangeScope[] {
  const named: ChangeScope[] = [];
  if (notice.catalogue !== undefined) named.push('catalogue');
  if (notice.fact !== undefined) named.push('fact');
  if (notice.run !== undefined) named.push('run');
  return named;
}

function wire(stream: SharedStream): void {
  const source = stream.source;
  source.addEventListener('change', (event: MessageEvent<string>) => {
    if (source !== stream.source) return;
    let notice: ChangeNotice = { revision: '' };
    try {
      const data = JSON.parse(event.data) as Record<string, unknown>;
      notice = {
        revision: typeof data['revision'] === 'string' ? data['revision'] : '',
        ...(Array.isArray(data['kinds']) ? { kinds: data['kinds'].filter((kind): kind is string => typeof kind === 'string') } : {}),
        ...(data['structure'] === true ? { structure: true } : {}),
        ...(typeof data['catalogue'] === 'string' ? { catalogue: data['catalogue'] } : {}),
        ...(typeof data['fact'] === 'string' ? { fact: data['fact'] } : {}),
        ...(typeof data['run'] === 'string' ? { run: data['run'] } : {}),
      };
    } catch {
      // A notice without JSON is a revision change alone.
    }
    const named = scopesIn(notice);
    const moved = named.filter((scope) => stream.scopes[scope] !== notice[scope]);
    const first = stream.seenRevision === undefined;
    const duplicate = notice.revision === stream.seenRevision && (!stream.reconnecting || moved.length === 0);
    stream.reconnecting = false;
    // A repeated global revision can only add scope information, as when an opening snapshot follows a commit.
    for (const scope of named) {
      if (!duplicate || stream.scopes[scope] === undefined) stream.scopes[scope] = notice[scope];
    }
    stream.seenRevision = notice.revision;
    if (first) {
      for (const opened of stream.opening) opened();
      return;
    }
    if (duplicate || (named.length > 0 && moved.length === 0 && notice.structure !== true)) return;
    changes += 1;
    const counted: ChangeNotice = { ...notice, ...(moved.length === 0 ? {} : { moved }) };
    for (const listener of stream.listeners) listener(counted);
  });
  source.addEventListener('error', () => {
    if (source === stream.source) reportOffline('offline', { stream: true });
  });
  // The transport is back; what moved meanwhile is the opening notice's to say (ALX-2181, the review of ALX-2200 finding
  // 9): a stream that reconnected on its own invalidates no read, and only the scopes the notice names are read again.
  source.addEventListener('open', () => {
    if (source !== stream.source) return;
    stream.reconnecting = stream.seenRevision !== undefined;
    reportOnline({ revalidate: false });
  });
}

function streamFor(base: string): SharedStream {
  let stream = changeStreams.get(base);
  if (stream === undefined) {
    stream = { source: new EventSource(eventsAddress(base)), listeners: new Set(), opening: new Set(), reconnecting: false, seenRevision: undefined, scopes: {} };
    wire(stream);
    changeStreams.set(base, stream);
  }
  return stream;
}

/** A server that refused the stream closes it for good; a return replaces it, keeping the last revision. */
function reopenChangeStream(base: string): void {
  const stream = changeStreams.get(base);
  if (stream === undefined || stream.source.readyState !== 2) return;
  const old = stream.source;
  stream.source = new EventSource(eventsAddress(base));
  wire(stream);
  old.close();
}

/** Sections share the frame's publication gate, including while it retains an older page. */
export const ChangeStreamEnabled = createContext(true);

export function noticeMoves(notice: ChangeNotice, ...scopes: ChangeScope[]): boolean {
  if (notice.structure === true) return scopes.includes('catalogue');
  const moved = notice.moved ?? (notice.kinds === undefined ? CHANGE_SCOPE_NAMES : ['fact']);
  return scopes.some(scope => moved.includes(scope));
}

/** Calls the listener for committed changes. Its opening snapshot can fence the frame's first graph read. */
export function useChangeStream(base: string, onChange: (notice: ChangeNotice) => void, enabled = true, onOpening?: () => void): void {
  const published = useContext(ChangeStreamEnabled);
  const listener = useRef(onChange);
  listener.current = onChange;
  const opening = useRef(onOpening);
  opening.current = onOpening;
  const connection = useConnection();
  useEffect(() => {
    if (!enabled || !published) return;
    if (typeof EventSource === 'undefined') {
      opening.current?.();
      return;
    }
    const stream = streamFor(base);
    const call = (notice: ChangeNotice): void => { listener.current(notice); };
    const opened = (): void => { opening.current?.(); };
    stream.listeners.add(call);
    stream.opening.add(opened);
    if (stream.seenRevision !== undefined) opened();
    return () => {
      stream.listeners.delete(call);
      stream.opening.delete(opened);
      if (stream.listeners.size === 0) {
        stream.source.close();
        if (changeStreams.get(base) === stream) changeStreams.delete(base);
        forgetReadsWhenIdle();
      }
    };
  }, [base, enabled, published]);
  useEffect(() => {
    if (!enabled || !published || typeof EventSource === 'undefined') return;
    if (connection.recovery > 0) reopenChangeStream(base);
  }, [base, connection.recovery, enabled, published]);
}

/** A command section refreshes only the keys that read the scopes it displays. */
export function useScopedChange(base: string, reload: () => void, ...scopes: ChangeScope[]): void {
  useChangeStream(base, notice => { if (noticeMoves(notice, ...scopes)) reload(); });
}

/** A tab with no reader and no stream forgets what it read: the next app on the page starts from nothing. */
function forgetReadsWhenIdle(): void {
  if (changeStreams.size > 0) return;
  for (const entry of readEntries.values()) if (entry.listeners.size > 0) return;
  for (const entry of readEntries.values()) entry.controller?.abort();
  readEntries.clear();
  queuedReloads.clear();
  changes = 0;
  resetPublicationWhenIdle();
}
