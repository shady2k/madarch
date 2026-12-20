import type { JsonValue, PlatformEvent } from "@madarch/contract-queue";
import type { RuleAuthority } from "@madarch/contract-operations";
export interface AutomationRule {
  /** Persisted definition revision; change it whenever the rule definition changes. */
  readonly revision: string;
  readonly authority: RuleAuthority;
  readonly permissions: readonly string[];
  readonly trigger: { readonly topic: string } | { readonly cron: string; readonly timeZone: string };
  readonly condition?: (event: PlatformEvent) => boolean;
  readonly operation: string;
  readonly input?: JsonValue;
  readonly retryLimit?: number;
}

export interface AutomationRun {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly eventId: string;
  readonly attempt: number;
  readonly status: "skipped" | "denied" | "revoked" | "completed" | "failed" | "unknown";
}
export interface Automation {
  history(workspaceId: string): readonly AutomationRun[];
}
