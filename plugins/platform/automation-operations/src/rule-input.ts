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
function parseTrigger(value: unknown): AutomationRule["trigger"] {
  const trigger = object(value);
  if (trigger.manual === true && Object.keys(trigger).length === 1) return { manual: true };
  if (trigger.manual !== undefined) throw new Error("Expected one trigger");
  if (trigger.topic !== undefined) {
    if (trigger.cron !== undefined || trigger.timeZone !== undefined) throw new Error("Expected one trigger");
    return { topic: text(trigger.topic) };
  }
  const cron = text(trigger.cron);
  const timeZone = text(trigger.timeZone);
  CronExpressionParser.parse(cron, { tz: timeZone }).next();
  return { cron, timeZone };
}
function target(value: unknown) {
  const name = text(value);
  if (name.startsWith("automation.")) throw new Error("Automation cannot manage automation");
  return name;
}
export function parseRule(value: unknown) {
  const rule = object(value);
  if (typeof rule.enabled !== "boolean") throw new Error("Expected enabled flag");
  return {
    name: text(rule.name),
    enabled: rule.enabled,
    trigger: parseTrigger(rule.trigger),
    operation: target(rule.operation),
    ...(rule.input !== undefined ? { input: rule.input } : {}),
  };
}
export function parseUpdate(value: unknown) {
  return { ...parseRevision(value), ...parseRule(value) };
}
export function parseEmpty(value: unknown) {
  if (value !== undefined && Object.keys(object(value)).length !== 0) throw new Error("Expected no arguments");
  return {};
}
