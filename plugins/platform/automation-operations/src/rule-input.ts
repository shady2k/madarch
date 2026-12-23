import type { AutomationRule } from "@madarch/contract-automation";
import { CronExpressionParser } from "cron-parser";
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty string");
  return value.trim();
}
export function parseId(value: unknown) {
  return { id: text(object(value).id) };
}
export function parseDispatch(value: unknown) {
  const input = object(value).input;
  return { ...parseRevision(value), ...(input === undefined ? {} : { dispatch: { input } }) };
}
export function parseRevision(value: unknown) {
  return { ...parseId(value), revision: text(object(value).revision) };
}
type RuleInput = Pick<AutomationRule, "name" | "enabled" | "trigger" | "operation" | "input">;
function normalizeTrigger(trigger: AutomationRule["trigger"]): AutomationRule["trigger"] {
  if ("manual" in trigger) return trigger;
  if ("topic" in trigger) return { topic: trigger.topic.trim() };
  return { cron: trigger.cron.trim(), timeZone: trigger.timeZone.trim() };
}
export function validateRule(raw: unknown): boolean {
  const rule = raw as RuleInput;
  const trigger = normalizeTrigger(rule.trigger);
  if ("cron" in trigger) CronExpressionParser.parse(trigger.cron, { tz: trigger.timeZone }).next();
  return !rule.operation.trim().startsWith("automation.");
}
export function parseRule(value: unknown): RuleInput {
  const { name, enabled, trigger, operation, input } = value as RuleInput;
  return {
    name: name.trim(),
    enabled,
    trigger: normalizeTrigger(trigger),
    operation: operation.trim(),
    ...(input === undefined ? {} : { input }),
  };
}
export function parseUpdate(value: unknown) {
  return { ...parseRevision(value), ...parseRule(value) };
}
export function parseEmpty(value: unknown) {
  if (value !== undefined && Object.keys(object(value)).length !== 0) throw new Error("Expected no arguments");
  return {};
}
