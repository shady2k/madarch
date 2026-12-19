import type { ServiceToken } from "@madarch/plugin-api";

export type FillMode = "deterministic" | "agent";
export type FillCoverage = "full" | "gaps";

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

export interface FillBudget {
  readonly maxTurns?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
}

export interface FillScope {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
}

interface FillFactBase {
  readonly id: string;
  readonly value: Readonly<Record<string, unknown>>;
  readonly evidence: FillEvidence;
  readonly validFrom: string;
}

export interface FillNodeFact extends FillFactBase {
  readonly kind: "node";
  readonly entityType: string;
}

export interface FillEdgeFact extends FillFactBase {
  readonly kind: "edge";
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
}

export type FillFact = FillNodeFact | FillEdgeFact;

export interface FillProblem {
  readonly producerId: string;
  readonly path?: string;
  readonly line?: number;
  readonly message: string;
}

export interface FillFactBatch {
  readonly producerId: string;
  readonly commitSha: string;
  readonly facts: readonly FillFact[];
  readonly problems?: readonly FillProblem[];
}

export interface FillProducerInput {
  readonly source: FillSource;
  readonly budget?: FillBudget;
  readonly requestId?: string;
  readonly validFrom?: string;
  readonly verifiedAt?: string;
}

export interface FillProducerContext {
  readonly signal: AbortSignal;
  readonly now: () => string;
}

export interface FillProducer {
  readonly id: string;
  readonly name: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly produces: readonly string[] | "*";
  readonly reads?: readonly string[];
  run(input: FillProducerInput, ctx: FillProducerContext): Promise<FillFactBatch>;
}

export interface FillProducerDescriptor {
  readonly id: string;
  readonly name: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly produces: readonly string[] | "*";
  readonly reads?: readonly string[];
}

export interface FillPlanStep extends FillProducerDescriptor {
  readonly order: number;
}

export interface FillPlan {
  readonly steps: readonly FillPlanStep[];
  readonly skipped: readonly string[];
}

export interface FillProducerReport {
  readonly producerId: string;
  readonly mode: FillMode;
  readonly coverage: FillCoverage;
  readonly status: "completed" | "partial" | "failed" | "cancelled";
  readonly nodes: number;
  readonly edges: number;
  readonly problems: readonly FillProblem[];
  readonly error?: string;
}

export interface FillRunInput extends FillProducerInput {
  readonly scope: FillScope;
  readonly producers?: readonly string[];
}

export interface FillRunReport {
  readonly runId: string;
  readonly status: "completed" | "partial" | "failed" | "cancelled";
  readonly commitSha: string;
  readonly outcome: "committed" | "rolled_back" | "unknown";
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly producers: readonly FillProducerReport[];
  readonly problems: readonly FillProblem[];
}

export interface FillStatus {
  readonly running: boolean;
  readonly runs: number;
  readonly lastRun?: FillRunReport;
}

export interface FillService {
  producers(): readonly FillProducerDescriptor[];
  plan(producerIds?: readonly string[]): FillPlan;
  run(input: FillRunInput, signal: AbortSignal): Promise<FillRunReport>;
  status(graphId: string): FillStatus;
}

export const fill: ServiceToken<FillService> = { name: "fill.v1" };
