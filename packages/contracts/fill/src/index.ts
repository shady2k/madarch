import type { ServiceToken } from "@madarch/plugin-api";
export type FillMode = "deterministic" | "agent";
export type FillCoverage = "full" | "gaps";
export type FillOutcome = "committed" | "rolled_back" | "unknown";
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
export type FillOwnerRef = { readonly ref: string; readonly kind: string; readonly where: Readonly<Record<string, unknown>> };
export interface FillEntityIntent {
  readonly intent: "entity";
  readonly ref: string;
  readonly entityKind: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly ownerRef?: string;
  readonly ownerKind?: string;
  readonly ownerWhere?: Readonly<Record<string, unknown>>;
  readonly evidence: FillEvidence;
  readonly validFrom: string;
}
export interface FillRelationIntent {
  readonly intent: "relation";
  readonly relationType: string;
  readonly fromRef: string;
  readonly fromKind: string;
  readonly fromWhere?: Readonly<Record<string, unknown>>;
  readonly fromOwner?: FillOwnerRef;
  readonly toRef: string;
  readonly toKind: string;
  readonly toWhere?: Readonly<Record<string, unknown>>;
  readonly toOwner?: FillOwnerRef;
  readonly note?: string;
  readonly evidence: FillEvidence;
  readonly validFrom: string;
}
export type FillIntent = FillEntityIntent | FillRelationIntent;
export type FillProblem = { readonly producerId: string; readonly path?: string; readonly line?: number; readonly message: string };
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
export type FillProducerContext = { readonly signal: AbortSignal; readonly now: () => string };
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
type AgentToolSpec = { readonly name: string; readonly description: string; readonly parameters?: Readonly<Record<string, unknown>> };
export type FillAgentTask = { readonly instructions: string; readonly initialMessage: string; readonly tools: readonly AgentToolSpec[] };
export type FillAgentParseResult =
  | { readonly ok: true; readonly status: "continue" | "complete" | "partial"; readonly proposals: readonly unknown[] }
  | { readonly ok: false; readonly error: string };
type Row = Readonly<Record<string, unknown>>;
type EvidenceReader = (c: FillAgentCitation) => Promise<{ readonly node: Row; readonly excerpt: Row }>;
type VerifyTurnIn = {
  readonly text: string;
  readonly allowedKinds: ReadonlySet<string>;
  readonly existingIntents: number;
  readonly existingProblems: number;
  readonly runInput: FillProducerInput;
  readonly verifiedAt: string;
  readonly signal: AbortSignal;
  readonly readEvidence: EvidenceReader;
};
type VerifyTurnOut = { readonly intents: readonly FillIntent[]; readonly problems: readonly FillProblem[]; readonly nextMessage?: string };
export interface FillAgentProducer {
  readonly id: string;
  readonly name: string;
  readonly mode: "agent";
  readonly coverage: FillCoverage;
  readonly produces: readonly string[] | "*";
  readonly reads?: readonly string[];
  prepare(i: { readonly inventory: unknown; readonly contentLanguage: string; readonly toolDescriptions?: Readonly<Record<string, string>> }): FillAgentTask;
  verifyTurn(i: VerifyTurnIn): Promise<VerifyTurnOut>;
}
export interface FillProducerDescriptor {
  readonly id: string;
  readonly name: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly produces: readonly string[] | "*";
  readonly reads?: readonly string[];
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
  readonly status: "completed" | "partial" | "failed" | "cancelled";
  readonly nodes: number;
  readonly edges: number;
  readonly skippedKinds: readonly string[];
  readonly problems: readonly FillProblem[];
  readonly error?: string;
}
export type FillRunInput = FillProducerInput & { readonly scope: FillScope; readonly producers?: readonly string[] };
export interface FillRunReport {
  readonly runId: string;
  readonly status: "completed" | "partial" | "failed" | "cancelled";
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
