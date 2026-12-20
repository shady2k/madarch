import type { SourceSnapshot } from "@madarch/contract-source";
import type { ServiceToken } from "@madarch/plugin-api";
export type FillMode = "deterministic" | "agent";
export type FillCoverage = "full" | "gaps";
export type FillOutcome = "committed" | "rolled_back" | "unknown";
type Row = Readonly<Record<string, unknown>>;
type Status = "completed" | "partial" | "failed" | "cancelled";
export interface FillSource {
  readonly kind: "git-repo" | "directory";
  readonly path: string;
  readonly revision?: string;
  readonly commitSha?: string;
  readonly repository?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}
export interface FillEvidence {
  readonly source: string;
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly commitSha: string;
  readonly digest: string;
  readonly verifiedAt: string;
}
export type FillBudget = { readonly maxTurns?: number; readonly maxTokens?: number; readonly timeoutMs?: number };
export type FillScope = { readonly graphId: string; readonly subject: string; readonly revision: string };
export type FillOwnerRef = { readonly ref: string; readonly kind: string; readonly where: Row };
export interface FillEntityIntent {
  readonly intent: "entity";
  readonly ref: string;
  readonly entityKind: string;
  readonly fields: Row;
  readonly ownerRef?: string;
  readonly ownerKind?: string;
  readonly ownerWhere?: Row;
  readonly evidence: FillEvidence;
  readonly validFrom: string;
}
export interface FillRelationIntent {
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
  readonly evidence: FillEvidence;
  readonly validFrom: string;
}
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
export interface FillProducerContext {
  readonly signal: AbortSignal;
  readonly snapshot?: SourceSnapshot;
  readonly now: () => string;
}
export interface FillProducer {
  readonly id: string;
  readonly name: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly produces: readonly string[] | "*";
  readonly reads?: readonly string[];
  run(input: FillProducerInput, ctx: FillProducerContext): Promise<FillBatch>;
}
export type FillAgentCitation = { readonly id: string; readonly lineStart: number; readonly lineEnd: number };
export type FillAgentFact =
  | Omit<FillEntityIntent, "evidence" | "validFrom">
  | Omit<FillRelationIntent, "evidence" | "validFrom">;
export type FillAgentProposal = { readonly fact: FillAgentFact; readonly citation: FillAgentCitation };
export type FillAgentTask = {
  readonly instructions: string;
  readonly initialMessage: string;
  readonly tools: readonly { readonly name: string; readonly description: string; readonly parameters?: Row }[];
};
export type FillAgentParseResult =
  | { readonly ok: true; readonly status: "continue" | "complete" | "partial"; readonly proposals: readonly unknown[] }
  | { readonly ok: false; readonly error: string };
type AgentSessionIn = {
  readonly schemas: readonly (readonly [string, string, unknown])[];
  readonly contentLanguage: string;
  readonly toolDescs: Readonly<Record<string, string>>;
  readonly input: FillProducerInput;
  readonly allowedKinds: ReadonlySet<string>;
  readonly now: () => string;
  readonly readTool: (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly signal: AbortSignal;
};
type AgentSessionOut = {
  readonly task: FillAgentTask;
  readonly handlers: {
    onToolCall(callId: string, name: string, args: unknown, signal: AbortSignal): Promise<unknown>;
    onText(text: string, signal: AbortSignal): Promise<string | undefined>;
    onStop(reason: string): void;
  };
  finish(): FillBatch;
};
export interface FillAgentProducer extends Omit<FillProducer, "mode" | "run"> {
  readonly mode: "agent";
  createSession(input: AgentSessionIn): Promise<AgentSessionOut>;
}
export interface FillProducerDescriptor extends Omit<FillProducer, "run"> {
  readonly availableKinds: readonly string[];
  readonly disabledKinds: readonly string[];
}
export type FillPlanStep = FillProducerDescriptor & { readonly order: number };
export type FillPlan = {
  readonly steps: readonly FillPlanStep[];
  readonly skipped: readonly string[];
  readonly availableKinds: readonly string[];
  readonly disabledKinds: readonly string[];
};
export interface FillProducerReport {
  readonly producerId: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly status: Status;
  readonly nodes: number;
  readonly edges: number;
  readonly skippedKinds: readonly string[];
  readonly problems: readonly FillProblem[];
  readonly error?: string;
}
export type FillRunInput = FillProducerInput & { readonly scope: FillScope; readonly producers?: readonly string[] };
export interface FillRunReport {
  readonly runId: string;
  readonly status: Status;
  readonly commitSha: string;
  readonly outcome: FillOutcome;
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly skippedKinds: readonly string[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly producers: readonly FillProducerReport[];
  readonly problems: readonly FillProblem[];
}
export type FillStatus = { readonly running: boolean; readonly runs: number; readonly lastRun?: FillRunReport };
export interface FillService {
  producers(): readonly FillProducerDescriptor[];
  plan(producerIds?: readonly string[]): FillPlan;
  run(input: FillRunInput, signal: AbortSignal): Promise<FillRunReport>;
  status(graphId: string): FillStatus;
}
export const fill: ServiceToken<FillService> = { name: "fill", version: "1.0.0" };

export function fillReportStatus(
  producers: readonly FillProducerReport[],
  outcome: FillOutcome,
): FillRunReport["status"] {
  if (outcome === "rolled_back") return "cancelled";
  if (outcome === "unknown") return "partial";
  if (producers.length && producers.every((item) => item.status === "failed")) return "failed";
  return producers.some((item) => item.status !== "completed") ? "partial" : "completed";
}
