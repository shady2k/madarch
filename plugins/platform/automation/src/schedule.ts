import { CronExpressionParser } from "cron-parser";
import type { Delivery, PlatformEvent } from "@madarch/contract-queue";
import type { AutomationRule } from "./types.ts";

export const runKey = (workspaceId: string, ruleId: string): string => JSON.stringify([workspaceId, ruleId]);

export function ruleBinding(rule: AutomationRule): string {
  const { ruleId, principalId } = rule.authority;
  return JSON.stringify([ruleId, rule.revision, principalId, [...new Set(rule.permissions)].sort()]);
}

export function deliveryFor(rule: AutomationRule, event: PlatformEvent): Delivery {
  return {
    channel: "automation",
    event,
    subscriptionId: ruleBinding(rule),
    retryLimit: rule.retryLimit ?? 3,
  };
}

export function nextOccurrence(rule: AutomationRule, after: Date): Delivery | undefined {
  if (!("cron" in rule.trigger)) return;
  const { cron, timeZone } = rule.trigger;
  const next = CronExpressionParser.parse(cron, { currentDate: after, tz: timeZone }).next().toDate().toISOString();
  const event = {
    id: JSON.stringify(["automation.schedule", ruleBinding(rule), next]),
    workspaceId: rule.authority.workspaceId,
    topic: "automation.schedule",
    payload: { at: next, timeZone },
  };
  return { ...deliveryFor(rule, event), notBefore: next };
}

const validRetryLimit = (limit: number) => Number.isSafeInteger(limit) && limit >= 0;

function validateRule(rule: AutomationRule): void {
  const { workspaceId, ruleId, principalId } = rule.authority;
  if (![workspaceId, ruleId, principalId, rule.revision, rule.operation].every(Boolean))
    throw new Error("Incomplete automation binding");
  if ("cron" in rule.trigger && !rule.trigger.timeZone) throw new Error("Automation schedule requires a time zone");
  if (!validRetryLimit(rule.retryLimit ?? 3)) throw new Error("Invalid automation retry limit");
}
export function bindRules(definitions: readonly AutomationRule[]): ReadonlyMap<string, AutomationRule> {
  const rules = new Map<string, AutomationRule>();
  for (const rule of definitions) {
    validateRule(rule);
    const { workspaceId, ruleId } = rule.authority;
    const key = runKey(workspaceId, ruleId);
    if (rules.has(key)) throw new Error("Duplicate automation rule");
    nextOccurrence(rule, new Date());
    rules.set(key, {
      ...rule,
      authority: { ...rule.authority },
      trigger: { ...rule.trigger },
      permissions: [...rule.permissions],
    });
  }
  return rules;
}
