import { useState } from "react";
import { type UiComponentContext, jsonObject, type JsonValue } from "@madarch/contract-ui";
import { available, fText, type Bindings, type Row } from "./rows.tsx";

type Json = JsonValue | undefined;

export interface Props {
  readonly context: UiComponentContext;
  readonly bindings: Bindings;
  readonly rule: Row;
  readonly close: () => void;
  readonly saved: () => void;
}
const trigOf = (r: Row, b: Bindings) => (b.ruleFields ? jsonObject(r[b.ruleFields.trigger]) : undefined);
const initialInput = (rule: Row, b: Bindings) => jsonInput(b.ruleFields ? rule[b.ruleFields.input] : undefined);
const jsonInput = (v: Json) => (v === undefined ? "" : JSON.stringify(v));
function initialTrigger(rule: Row, b: Bindings) {
  const trig = trigOf(rule, b);
  const tf = b.triggerFields;
  const topic = fText(trig, tf?.topic);
  const cron = fText(trig, tf?.cron);
  return { mode: topic ? "event" : cron ? "schedule" : "manual", topic, cron, zone: fText(trig, tf?.timeZone) };
}
function initial(rule: Row, b: Bindings) {
  const rf = b.ruleFields;
  return {
    ...initialTrigger(rule, b),
    name: fText(rule, rf?.name),
    enabled: !rf || rule[rf.enabled] !== false,
    operation: fText(rule, rf?.operation),
    input: initialInput(rule, b),
  };
}
const triggerOf = (f: ReturnType<typeof initial>, tf: Bindings["triggerFields"]) =>
  !tf || f.mode === "manual"
    ? { manual: true }
    : f.mode === "event"
      ? { [tf.topic]: f.topic }
      : { [tf.cron]: f.cron, [tf.timeZone]: f.zone };
const bodyOf = (f: ReturnType<typeof initial>, b: Bindings) => ({
  name: f.name,
  operation: f.operation,
  enabled: f.enabled,
  trigger: triggerOf(f, b.triggerFields),
  ...(f.input.trim() ? { input: JSON.parse(f.input) as Json } : {}),
});
function writeOp(remove: boolean, id: string, b: Bindings) {
  const ops = b.operations?.rule;
  return remove ? ops?.delete : id ? ops?.update : ops?.create;
}
function writeArgs(remove: boolean, id: string, rev: string, f: ReturnType<typeof initial>, b: Bindings) {
  return remove ? { id, revision: rev } : { ...(id ? { id, revision: rev } : {}), ...bodyOf(f, b) };
}
export function useEditor({ context, bindings, rule, saved }: Props) {
  const [fields, set] = useState(() => initial(rule, bindings));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [id, revision] = [fText(rule, bindings.ruleFields?.id), fText(rule, bindings.ruleFields?.revision)];
  async function write(remove: boolean) {
    const op = writeOp(remove, id, bindings);
    if (pending) return;
    if (!available(context, op)) {
      setFailed(true);
      return;
    }
    setPending(true);
    setFailed(false);
    try {
      await context.invoke(op, writeArgs(remove, id, revision, fields, bindings), context.signal);
      if (!context.signal.aborted) saved();
    } catch {
      if (!context.signal.aborted) setFailed(true);
    } finally {
      setPending(false);
    }
  }
  const change = (key: Exclude<keyof typeof fields, "enabled">, value: string) => {
    const opposite = key === "topic" ? { cron: "", zone: "" } : key === "cron" ? { topic: "" } : {};
    set((cur) => ({ ...cur, ...(value.trim() ? opposite : {}), [key]: value }));
  };
  return { fields, set, change, pending, failed, confirm, setConfirm, id, write };
}
