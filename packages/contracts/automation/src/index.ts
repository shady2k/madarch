import type { JsonValue } from "@madarch/contract-queue";
import type { ServiceToken } from "@madarch/plugin-api";

export interface AutomationRule {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly revision: string;
  readonly principalId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly trigger: { readonly topic: string } | { readonly cron: string; readonly timeZone: string };
  readonly operation: string;
  readonly permissions: readonly string[];
  readonly input?: JsonValue;
  readonly retryLimit?: number;
}

export type AutomationOutcome = "completed" | "failed" | "cancelled" | "skipped" | "denied" | "revoked" | "unknown";

export interface AutomationProgress {
  readonly sequence: number;
  readonly at: string;
  readonly kind: "progress" | "usage";
  readonly value: JsonValue;
}

export interface AutomationRun {
  readonly workspaceId: string;
  readonly runId: string;
  readonly ruleId: string;
  readonly ruleRevision: string;
  readonly name: string;
  readonly startedAt: string;
  readonly status: "running" | AutomationOutcome;
  readonly finishedAt?: string;
}

export interface AutomationStore {
  listRules(workspaceId: string, signal: AbortSignal): Promise<readonly AutomationRule[]>;
  getRule(workspaceId: string, ruleId: string, signal: AbortSignal): Promise<AutomationRule | undefined>;
  saveRule(rule: AutomationRule, expectedRevision: string | null, signal: AbortSignal): Promise<boolean>;
  deleteRule(workspaceId: string, ruleId: string, revision: string, signal: AbortSignal): Promise<boolean>;
  listRuns(workspaceId: string, signal: AbortSignal): Promise<readonly AutomationRun[]>;
  getRun(workspaceId: string, runId: string, signal: AbortSignal): Promise<AutomationRun | undefined>;
  createRun(run: AutomationRun & { readonly status: "running" }, signal: AbortSignal): Promise<void>;
  finishRun(
    run: AutomationRun & { readonly status: AutomationOutcome; readonly finishedAt: string },
    signal: AbortSignal,
  ): Promise<boolean>;
  appendProgress(workspaceId: string, runId: string, event: AutomationProgress, signal: AbortSignal): Promise<boolean>;
  listProgress(workspaceId: string, runId: string, signal: AbortSignal): Promise<readonly AutomationProgress[]>;
}

export interface AutomationRuntime {
  start(workspaceId: string, ruleId: string, signal: AbortSignal): Promise<AutomationRun>;
  cancel(workspaceId: string, runId: string): boolean;
}

export const automationStore: ServiceToken<AutomationStore> = { name: "automation.storage", version: "1.0.0" };
export const automationRuntime: ServiceToken<AutomationRuntime> = { name: "automation.runtime", version: "1.0.0" };
