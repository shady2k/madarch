import type { SourceSnapshot } from "@madarch/contract-source";
import type { ServiceToken } from "@madarch/plugin-api";
export type FillMode = "deterministic" | "agent";
export type FillCoverage = "full" | "gaps";
export type FillOutcome = "committed" | "rolled_back" | "unknown";
type Row = Readonly<Record<string, unknown>>;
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
export type FillEntityIntent = Ev & {
  readonly intent: "entity";
  readonly ref: string;
  readonly entityKind: string;
  readonly fields: Row;
  readonly ownerRef?: string;
  readonly ownerKind?: string;
  readonly ownerWhere?: Row;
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
};
export interface FillProducerInput {
  readonly source: FillSource;
  readonly budget?: FillBudget;
  readonly requestId?: string;
  readonly validFrom?: string;
  readonly verifiedAt?: string;
  readonly contentLanguage?: string;
}
export type FillProducerContext = {
  readonly signal: AbortSignal;
  readonly snapshot?: SourceSnapshot;
  readonly availableKinds?: ReadonlySet<string>;
  readonly now: () => string;
};
export interface FillProducer {
  readonly id: string;
  readonly name: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly produces: Ss | "*";
  readonly reads?: Ss;
  run(input: FillProducerInput, ctx: FillProducerContext): Promise<FillBatch>;
}
export type FillAgentCitation = { readonly id: string; readonly lineStart: number; readonly lineEnd: number };
export type FillAgentFact = Omit<FillEntityIntent, keyof Ev> | Omit<FillRelationIntent, keyof Ev>;
export type FillAgentProposal = { readonly fact: FillAgentFact; readonly citation: FillAgentCitation };
export type FillAgentTask = {
  readonly instructions: string;
  readonly initialMessage: string;
};
export type FillAgentParseResult =
  | { readonly ok: true; readonly status: "continue" | "complete" | "partial"; readonly proposals: readonly unknown[] }
  | { readonly ok: false; readonly error: string };
type AgentSessionIn = {
  readonly schemas: readonly (readonly [string, string, unknown])[];
  readonly contentLanguage: string;
  readonly input: FillProducerInput;
  readonly allowedKinds: ReadonlySet<string>;
  readonly now: () => string;
  readonly readTool: (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly signal: AbortSignal;
};
type AgentSessionOut = {
  readonly task: FillAgentTask;
  readonly handlers: {
    onText(text: string, signal: AbortSignal): Promise<string | undefined>;
    onStop(reason: string): void;
  };
  finish(): FillBatch;
};
export interface FillAgentProducer extends Omit<FillProducer, "mode" | "run"> {
  readonly mode: "agent";
  createSession(input: AgentSessionIn): Promise<AgentSessionOut>;
}
export type FillProducerDescriptor = Omit<FillProducer, "run"> & Ks;
export type FillPlanStep = FillProducerDescriptor & { readonly order: number };
export type FillPlan = Ks & { readonly steps: readonly FillPlanStep[]; readonly skipped: Ss };
export interface FillProducerReport {
  readonly producerId: string;
  readonly mode: FillMode;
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
  readonly mode?: FillMode;
  readonly kinds?: Ss;
};
export interface FillRunReport {
  readonly usage?: { readonly status: "complete" | "partial" | "unknown"; readonly totalTokens: number | null };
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
}
export type FillStatus = {
  readonly running: boolean;
  readonly runs: number;
  readonly lastRun?: FillRunReport;
  readonly reports: Readonly<Record<string, FillRunReport>>;
};
export interface FillService {
  producers(): readonly FillProducerDescriptor[];
  plan(producerIds?: Ss): FillPlan;
  run(input: FillRunInput, signal: AbortSignal): Promise<FillRunReport>;
  status(graphId: string): FillStatus;
}
export const fill: ServiceToken<FillService> = { name: "fill", version: "1.0.0" };
export function fillReportStatus(ps: readonly FillProducerReport[], o: FillOutcome): Status {
  if (o === "rolled_back") return "cancelled";
  if (o === "unknown") return "partial";
  if (ps.length && ps.every((item) => item.status === "failed")) return "failed";
  return ps.some((item) => item.status !== "completed") ? "partial" : "completed";
}
