import { defineOperation } from "@madarch/contract-operations";
import { isJsonValue, type JsonValue } from "@madarch/contract-object";

type JsonObject = Extract<JsonValue, { readonly [key: string]: JsonValue }>;

function jsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function objectArray(value: readonly object[] | object | null | undefined): value is readonly object[] {
  return Array.isArray(value);
}

function checkedObject(raw: object | undefined): JsonObject | undefined {
  if (!raw || !isJsonValue(raw) || jsonArray(raw)) return undefined;
  return raw;
}

function connectionRows(raw: object | undefined): { readonly items: readonly JsonObject[] } {
  const items = raw && "items" in raw ? raw.items : undefined;
  return {
    items:
      items && typeof items === "object" && objectArray(items)
        ? items.flatMap((item) => {
            const row = checkedObject(item);
            return row ? [row] : [];
          })
        : [],
  };
}

export const connectionsListOperation = defineOperation<Record<string, never>, ReturnType<typeof connectionRows>>(
  "connections.list",
  (raw) => connectionRows(raw && typeof raw === "object" ? raw : undefined),
);

export const connectionsTypesOperation = defineOperation<Record<string, never>, ReturnType<typeof connectionRows>>(
  "connections.types",
  (raw) => connectionRows(raw && typeof raw === "object" ? raw : undefined),
);

export const connectionsConnectOperation = defineOperation<
  { readonly type: string; readonly location: string; readonly name?: string; readonly branch?: string },
  JsonObject | undefined
>("connections.connect", (raw) => {
  if (!raw || typeof raw !== "object" || !("outcome" in raw) || raw.outcome !== "committed") return undefined;
  const value = "value" in raw ? raw.value : undefined;
  return value && typeof value === "object" ? checkedObject(value) : undefined;
});

export const connectionsRemoveOperation = defineOperation<{ readonly id: string }, boolean>(
  "connections.remove",
  (raw) => Boolean(raw && typeof raw === "object" && "outcome" in raw && raw.outcome === "committed"),
);

export const fillProducersOperation = defineOperation<Record<string, never>, { readonly items: readonly JsonValue[] }>(
  "fill.producers",
  (raw) => {
    const items = raw && typeof raw === "object" && "items" in raw ? raw.items : undefined;
    return { items: Array.isArray(items) ? items.filter((item) => isJsonValue(item)) : [] };
  },
);

/** Read the report projection used by run details. */
export const fillStatusOperation = defineOperation<
  { readonly runId?: string },
  { readonly running: boolean; readonly report?: JsonValue }
>("fill.status", (raw) => {
  if (!raw || typeof raw !== "object") return { running: false };
  const report = "report" in raw ? raw.report : undefined;
  const running = "running" in raw && raw.running === true;
  return { running, ...(isJsonValue(report) ? { report } : {}) };
});

import type { SourceSnapshot } from "@madarch/contract-source";
import type { ServiceToken } from "@madarch/plugin-api";
export type FillCoverage = "full" | "gaps";
export type FillCapability = "snapshot" | "ai" | "graph.read";
export type FillOutcome = "committed" | "rolled_back" | "unknown";
export type FillPlanNodeReason = "selected" | "dependency" | "gap" | "split";
export type FillPlanNodeStatus = "pending" | "waiting" | "running" | "done" | "skipped" | "failed";
export type FillLogLevel = "debug" | "info" | "warn" | "error";
type Row = Readonly<Record<string, AgentProposalValue | undefined>>;
type Ss = readonly string[];
type Status = "completed" | "partial" | "failed" | "cancelled";
type Ks = { readonly availableKinds: Ss; readonly disabledKinds: Ss };
type Ev = { readonly evidence: FillEvidence; readonly validFrom: string };
export interface FillSource {
  readonly kind: "git-repo" | "directory";
  readonly path: string;
  readonly connectionId?: string;
  readonly revision?: string;
  readonly commitSha?: string;
  readonly repository?: string;
  readonly include?: Ss;
  readonly exclude?: Ss;
}
export type FillEvidence = {
  readonly sourceId?: string;
  readonly source: string;
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly commitSha: string;
  readonly digest: string;
  readonly verifiedAt: string;
};
export type FillBudget = { readonly maxTurns?: number; readonly maxTokens?: number; readonly timeoutMs?: number };
export type FillScope = { readonly graphId: string; readonly subject: string; readonly revision: string };
export type FillOwnerRef = { readonly ref: string; readonly kind: string; readonly where: Row };
export type FillCounters = {
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  readonly fresh: number;
  readonly skipped: number;
  readonly errors: number;
  readonly needsReview: number;
};
export type FillUsageByModel = {
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly totalTokens: number | null;
  readonly status: "complete" | "partial" | "unknown";
};
export type FillUsage = {
  readonly status: "complete" | "partial" | "unknown";
  readonly totalTokens: number | null;
  readonly byModel?: readonly FillUsageByModel[];
  readonly budget?: { readonly maxTokens?: number };
  readonly cost?: number | null;
};
export type FillSourceRevision = {
  readonly id: string;
  readonly kind: string;
  readonly label?: string;
  readonly revision: string;
};
export type FillRunActions = { readonly stop: boolean; readonly retry: boolean; readonly retrySelected: boolean };
export type FillEntityIntent = Ev & {
  readonly intent: "entity";
  readonly ref: string;
  readonly entityKind: string;
  readonly fields: Row;
  readonly ownerRef?: string;
  readonly ownerKind?: string;
  readonly ownerWhere?: Row;
  readonly requiredRelations?: Readonly<Record<string, readonly FillOwnerRef[]>>;
};
export type FillRelationIntent = Ev & {
  readonly intent: "relation";
  readonly relationType: string;
  readonly fromRef: string;
  readonly fromKind: string;
  readonly fromWhere?: Row;
  readonly fromOwner?: FillOwnerRef;
  readonly toRef: string;
  readonly toKind: string;
  readonly toWhere?: Row;
  readonly toOwner?: FillOwnerRef;
  readonly note?: string;
};
export type FillIntent = FillEntityIntent | FillRelationIntent;
export type FillProblem = {
  readonly producerId: string;
  readonly path?: string;
  readonly line?: number;
  readonly message: string;
};
export type FillBatch = {
  readonly producerId: string;
  readonly commitSha: string;
  readonly intents: readonly FillIntent[];
  readonly problems?: readonly FillProblem[];
  readonly handoff?: string;
  readonly completedKinds?: readonly string[];
};
export interface FillProducerInput {
  readonly source: FillSource;
  readonly budget?: FillBudget;
  readonly requestId?: string;
  readonly validFrom?: string;
  readonly verifiedAt?: string;
  readonly contentLanguage?: string;
}
export type FillAgentCitation = { readonly id: string; readonly lineStart: number; readonly lineEnd: number };
export type FillAgentFact = Omit<FillEntityIntent, keyof Ev> | Omit<FillRelationIntent, keyof Ev>;
export type FillAgentProposal = { readonly fact: FillAgentFact; readonly citation: FillAgentCitation };
export type FillAgentTask = { readonly instructions: string; readonly initialMessage: string };
export type FillHandoffReason =
  | "context_warn_70"
  | "context_limit_80"
  | "timeout"
  | "max_turns"
  | "token_budget_exceeded"
  | "partial"
  | "continue";
export type FillFrontierHandoff = {
  readonly runId: string;
  readonly producerId: string;
  readonly sessionNumber: number;
  readonly completedKinds: readonly string[];
  readonly remainingKinds: readonly string[];
  readonly frontierKinds: readonly string[];
  readonly reason: FillHandoffReason;
  readonly notes: string;
  readonly commitSha: string;
  readonly updatedAt: string;
  readonly contextRatio?: number;
  readonly totalTokens?: number | null;
  readonly turnsUsed?: number;
};
export interface FillHandoffStore {
  save(scope: FillScope, handoff: FillFrontierHandoff, signal: AbortSignal): Promise<void>;
  load(
    scope: FillScope,
    runId: string,
    producerId: string,
    signal: AbortSignal,
  ): Promise<FillFrontierHandoff | undefined>;
}
export const fillHandoffStore: ServiceToken<FillHandoffStore> = {
  name: "fill.handoff-store",
  version: "1.0.0",
  contract: { requiredMethods: ["save", "load"], controls: { save: { 2: "signal" }, load: { 3: "signal" } } },
};
type AgentProposalValue =
  | string
  | number
  | boolean
  | null
  | readonly AgentProposalValue[]
  | { readonly [key: string]: AgentProposalValue | undefined };
export type FillAgentParseResult =
  | {
      readonly ok: true;
      readonly status: "continue" | "complete" | "partial";
      readonly proposals: readonly AgentProposalValue[];
      readonly handoff?: string;
      readonly completedKinds?: readonly string[];
    }
  | { readonly ok: false; readonly error: string };
export type FillAgentSessionInput = {
  readonly schemas: readonly (readonly [kind: string, prefix: string, schema: object | undefined])[];
  readonly contentLanguage: string;
  readonly committedParents?: readonly { readonly kind: string; readonly ref: string; readonly id: string }[];
  readonly input: FillProducerInput;
  readonly allowedKinds: ReadonlySet<string>;
  readonly now: () => string;
  readonly readTool: (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly signal: AbortSignal;
  readonly frontier?: readonly string[];
  readonly handoff?: FillFrontierHandoff;
};
export type FillAgentSession = {
  readonly task: FillAgentTask;
  readonly handlers: {
    onText(text: string, signal: AbortSignal): Promise<string | undefined>;
    onStop(reason: string): void;
  };
  finish(): FillBatch;
};
export type FillProducerContext = {
  readonly signal: AbortSignal;
  readonly snapshot?: SourceSnapshot;
  readonly availableKinds?: ReadonlySet<string>;
  readonly now: () => string;
  readonly runAgentSession?: (
    create: (input: FillAgentSessionInput) => Promise<FillAgentSession>,
  ) => Promise<FillBatch>;
};
type LogLocales = Readonly<Record<"en" | "ru", Readonly<{ title: string }>>>;
type ProducerBase = {
  readonly id: string;
  readonly name: string;
  readonly locales?: LogLocales | undefined;
  readonly coverage: FillCoverage;
  readonly produces: Ss | "*";
  readonly reads?: Ss;
  readonly dependsOn?: Ss;
  readonly capabilities?: readonly FillCapability[];
  readonly requiresAi?: boolean;
};
export interface FillProducer extends ProducerBase {
  run(input: FillProducerInput, ctx: FillProducerContext): Promise<FillBatch>;
}
export type FillProducerDescriptor = ProducerBase & Ks;
export type FillPlanNode = {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly unit: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly dependsOn: Ss;
  /** Each group needs one successful producer; distinct groups are mandatory. */
  readonly dependsOnAny?: readonly Ss[];
  readonly parentId?: string;
  readonly reason: FillPlanNodeReason;
  readonly status: FillPlanNodeStatus;
  readonly requiresAi?: boolean;
  readonly summary?: string;
  readonly error?: string;
  readonly skipReason?: string;
  readonly counters: FillCounters;
};
export type FillPlanDiagnostic = {
  readonly code:
    | "cycle"
    | "unknown_dependency"
    | "missing_parent"
    | "coverage_conflict"
    | "requires_ai"
    | "unsupported_kind"
    | "unknown_producer";
  readonly message: string;
  readonly chain?: Ss;
  readonly kind?: string;
  readonly producerIds?: Ss;
  readonly nodeId?: string;
};
export type FillAiBlock = { readonly message: string; readonly nodeIds: Ss; readonly actions: Ss };
export type FillPlan = Ks & {
  readonly nodes: readonly FillPlanNode[];
  readonly producers: readonly FillProducerDescriptor[];
  readonly skipped: Ss;
  readonly diagnostics: readonly FillPlanDiagnostic[];
  readonly blockedByAi?: FillAiBlock;
  readonly aiAvailable?: boolean;
};
export type FillLogEntry = {
  readonly id: string;
  readonly sequence: number;
  readonly runId: string;
  readonly nodeId?: string;
  readonly at: string;
  readonly level: FillLogLevel;
  readonly source: string;
  readonly message: string;
  readonly locales?: LogLocales;
  readonly sourceLocales?: LogLocales;
  readonly code?: string;
  readonly detail?: JsonValue;
};
export type FillPlanEvent =
  | {
      readonly version: "1.0.0";
      readonly type: "plan.initialized";
      readonly runId: string;
      readonly nodes: readonly FillPlanNode[];
      readonly diagnostics?: readonly FillPlanDiagnostic[];
    }
  | {
      readonly version: "1.0.0";
      readonly type: "plan.updated";
      readonly runId: string;
      readonly nodes: readonly FillPlanNode[];
    }
  | { readonly version: "1.0.0"; readonly type: "node.updated"; readonly runId: string; readonly node: FillPlanNode }
  | { readonly version: "1.0.0"; readonly type: "log"; readonly runId: string; readonly entry: FillLogEntry };
export interface FillProducerReport {
  readonly producerId: string;
  readonly coverage: FillCoverage;
  readonly status: Status;
  readonly nodes: number;
  readonly edges: number;
  readonly skippedKinds: Ss;
  readonly problems: readonly FillProblem[];
  readonly error?: string;
}
export type FillRunInput = FillProducerInput & {
  readonly scope: FillScope;
  readonly producers?: Ss;
  readonly kinds?: Ss;
  readonly assignments?: Readonly<Record<string, string>>;
};
export interface FillRunReport {
  readonly usage?: FillUsage;
  readonly runId: string;
  readonly status: Status;
  readonly commitSha: string;
  readonly outcome: FillOutcome;
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly skippedKinds: Ss;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly producers: readonly FillProducerReport[];
  readonly problems: readonly FillProblem[];
  readonly nodes?: readonly FillPlanNode[];
  readonly counters?: FillCounters;
  readonly sources?: readonly FillSourceRevision[];
  readonly diagnostics?: readonly FillPlanDiagnostic[];
  readonly actions?: FillRunActions;
}
export type FillStatus = {
  readonly running: boolean;
  readonly runs: number;
  readonly lastRun?: FillRunReport;
  readonly report?: FillRunReport;
};
export interface FillService {
  producers(): readonly FillProducerDescriptor[];
  plan(
    producerIds?: Ss,
    workspaceId?: string,
    kinds?: Ss,
    requiredOwners?: Readonly<Record<string, string | readonly string[]>>,
    assignments?: Readonly<Record<string, string>>,
  ): FillPlan;
  run(input: FillRunInput, signal: AbortSignal): Promise<FillRunReport>;
  status(graphId: string, runId?: string): FillStatus;
}
export const fill: ServiceToken<FillService> = { name: "fill", version: "1.0.0" };
export function requiresAiProducer(p: Pick<ProducerBase, "requiresAi" | "capabilities">): boolean {
  return p.requiresAi === true || p.capabilities?.includes("ai") === true;
}
export function fillReportStatus(ps: readonly FillProducerReport[], o: FillOutcome): Status {
  if (o === "rolled_back") return "cancelled";
  if (o === "unknown") return "partial";
  if (ps.length && ps.every((item) => item.status === "failed")) return "failed";
  return ps.some((item) => item.status !== "completed") ? "partial" : "completed";
}
