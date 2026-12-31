import type { AutomationRule } from "@madarch/contract-automation";
import { isJsonValue } from "@madarch/contract-object";
import { CronExpressionParser } from "cron-parser";
import { payloadDepth } from "./automation.operation-schemas.ts";
function object(value: unknown): object {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
  return value;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty string");
  return value.trim();
}
export function parseId(value: unknown) {
  const raw = object(value);
  return { id: text("id" in raw ? raw.id : undefined) };
}
function optionalInput(raw: object) {
  const input = "input" in raw ? raw.input : undefined;
  if (input !== undefined && !isJsonValue(input, payloadDepth)) throw new Error("Expected a JSON value");
  return input;
}
export function parseDispatch(value: unknown) {
  const input = optionalInput(object(value));
  return { ...parseRevision(value), ...(input === undefined ? {} : { dispatch: { input } }) };
}
export function parseRevision(value: unknown) {
  const raw = object(value);
  return { ...parseId(raw), revision: text("revision" in raw ? raw.revision : undefined) };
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
  const raw = object(value);
  const { name, enabled, trigger, operation } = raw as Omit<RuleInput, "input">;
  const input = optionalInput(raw);
  return {
    name: name.trim(),
    enabled,
    trigger: normalizeTrigger(trigger),
    operation: operation.trim(),
    ...(input === undefined ? {} : { input }),
  };
}
export function parseUpdate(value: unknown) {
  const rule = object(value);
  const rev = parseRevision(value);
  const isToggle = Object.keys(rule).every((key) => key === "id" || key === "revision" || key === "enabled");
  if (isToggle) {
    if (!("enabled" in rule) || typeof rule.enabled !== "boolean") throw new Error("Expected enabled flag");
    return { ...rev, enabled: rule.enabled };
  }
  return { ...rev, ...parseRule(value) };
}
function scheduleCount(raw: object): number {
  const requested = "count" in raw ? raw.count : undefined;
  const count = requested === undefined ? 5 : typeof requested === "number" ? requested : Number.NaN;
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error("Expected count between 1 and 10");
  return count;
}
export function parseSchedulePreview(value: unknown) {
  const raw = object(value);
  const count = scheduleCount(raw);
  return {
    cron: text("cron" in raw ? raw.cron : undefined),
    timeZone: text("timeZone" in raw ? raw.timeZone : undefined),
    count,
  };
}
export function parseEmpty(value: unknown) {
  if (value !== undefined && Object.keys(object(value)).length !== 0) throw new Error("Expected no arguments");
  return {};
}
