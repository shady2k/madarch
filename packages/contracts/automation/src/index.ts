export { automationRuleListOperation } from "./operations.ts";
import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";

type AutomationTrigger =
  | { readonly manual: true }
  | { readonly topic: string }
  | { readonly cron: string; readonly timeZone: string };

export interface AutomationWorkflow {
  readonly id: string;
  readonly name: string;
  readonly titles?: Readonly<Record<string, string>>;
  readonly operation: string;
  readonly input?: SafeJson;
}

export interface AutomationRule {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly revision: string;
  readonly principalId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly trigger: AutomationTrigger;
  readonly titles?: Readonly<Record<string, string>>;
  readonly operation: string;
  readonly permissions: readonly string[];
  readonly input?: SafeJson;
  readonly retryLimit?: number;
  /** Computed when reading rules: true if the trigger's event topic is currently unregistered or non-triggerable. */
  readonly autostartBlocked?: boolean;
  /** Computed human-readable reason when autostartBlocked is true. */
  readonly autostartBlockedReason?: string;
}

export type AutomationOutcome =
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "skipped"
  | "denied"
  | "revoked"
  | "unknown";

export interface AutomationProgress {
  readonly sequence: number;
  readonly at: string;
  readonly kind: "progress" | "usage";
  readonly value: unknown;
}

type RunTrigger =
  | { readonly kind: "manual" }
  | { readonly kind: "event"; readonly topic: string; readonly eventId: string }
  | { readonly kind: "schedule"; readonly cron: string; readonly timeZone: string; readonly scheduledAt: string };

export interface AutomationRunSummary {
  readonly records: number;
  readonly errors: number;
}

export interface AutomationRun {
  readonly audit?: Audit;
  readonly trigger?: RunTrigger;
  readonly safeParams?: SafeJson;
  readonly queuedAt?: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly ruleId: string;
  readonly ruleRevision: string;
  readonly principalId?: string;
  readonly name: string;
  readonly startedAt: string;
  readonly status: "queued" | "running" | AutomationOutcome;
  readonly finishedAt?: string;
  readonly error?: string;
  readonly summary?: AutomationRunSummary;
  readonly cancelRequested?: boolean;
}

export interface AutomationStore {
  schedules(
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<readonly (AutomationRule & { readonly savedAt: string })[]>;
  cancelRunningRun(workspaceId: string, runId: string, signal: AbortSignal): Promise<boolean>;
  listRules(workspaceId: string, signal: AbortSignal): Promise<readonly AutomationRule[]>;
  getRule(workspaceId: string, ruleId: string, signal: AbortSignal): Promise<AutomationRule | undefined>;
  saveRule(rule: AutomationRule, expectedRevision: string | null, signal: AbortSignal): Promise<boolean>;
  deleteRule(workspaceId: string, ruleId: string, revision: string, signal: AbortSignal): Promise<boolean>;
  listRuns(workspaceId: string, signal: AbortSignal): Promise<readonly AutomationRun[]>;
  getRun(workspaceId: string, runId: string, signal: AbortSignal): Promise<AutomationRun | undefined>;
  createRun(run: AutomationRun & { readonly status: "running" }, signal: AbortSignal): Promise<void>;
  queueRun(
    run: AutomationRun & { readonly status: "queued" },
    stage: (transaction: symbol) => Promise<void>,
    signal: AbortSignal,
    triggeredAt?: string,
  ): Promise<boolean>;
  claimRun(workspaceId: string, runId: string, signal: AbortSignal): Promise<AutomationRun | undefined>;
  cancelQueuedRun(workspaceId: string, runId: string, finishedAt: string, signal: AbortSignal): Promise<boolean>;
  finishRun(
    run: AutomationRun & { readonly status: AutomationOutcome; readonly finishedAt: string },
    signal: AbortSignal,
  ): Promise<boolean>;
  appendProgress(workspaceId: string, runId: string, event: AutomationProgress, signal: AbortSignal): Promise<boolean>;
  listProgress(workspaceId: string, runId: string, signal: AbortSignal): Promise<readonly AutomationProgress[]>;
}

export type AutomationDispatch = { readonly input: SafeJson };

export interface AutomationRuntime {
  start(
    rule: AutomationRule,
    signal: AbortSignal,
    dispatch?: AutomationDispatch,
    initiator?: NonNullable<Audit["causedBy"]>,
    safeParams?: SafeJson,
  ): Promise<AutomationRun>;
  cancel(workspaceId: string, runId: string, principalId: string, signal: AbortSignal): Promise<boolean>;
}

export const automationStore: ServiceToken<AutomationStore> = { name: "automation.storage", version: "1.0.0" };
export const automationRuntime: ServiceToken<AutomationRuntime> = { name: "automation.runtime", version: "1.0.0" };

export { automations, fillWorkflow } from "./fill-profile.ts";
