import { useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { text, type Row } from "./rows.tsx";

export interface Props {
  readonly context: UiComponentContext;
  readonly rule: Row;
  readonly close: () => void;
  readonly saved: () => void;
}
function initial(rule: Row) {
  const trigger = record(rule.trigger);
  return {
    name: text(rule.name),
    enabled: rule.enabled !== false,
    topic: text(trigger?.topic),
    cron: text(trigger?.cron),
    zone: text(trigger?.timeZone),
    operation: text(rule.operation),
    input: rule.input === undefined ? "" : JSON.stringify(rule.input),
  };
}

function request(fields: ReturnType<typeof initial>) {
  return {
    name: fields.name,
    operation: fields.operation,
    enabled: fields.enabled,
    trigger: fields.topic.trim() ? { topic: fields.topic } : { cron: fields.cron, timeZone: fields.zone },
    ...(fields.input.trim() ? { input: JSON.parse(fields.input) as unknown } : {}),
  };
}

function writeRequest(remove: boolean, id: string, revision: string, fields: ReturnType<typeof initial>) {
  if (remove) return { op: "delete", args: { id, revision } };
  return {
    op: id ? "update" : "create",
    args: { ...(id ? { id, revision } : {}), ...request(fields) },
  };
}

export function useEditor({ context, rule, saved }: Props) {
  const [fields, set] = useState(() => initial(rule));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const id = text(rule.ruleId);
  const revision = text(rule.revision);
  async function write(remove: boolean) {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      const { op, args } = writeRequest(remove, id, revision, fields);
      await context.invoke("automation.rule." + op, args, context.signal);
      if (!context.signal.aborted) saved();
    } catch {
      if (!context.signal.aborted) setFailed(true);
    } finally {
      setPending(false);
    }
  }
  function change(key: Exclude<keyof typeof fields, "enabled">, value: string) {
    const opposite = key === "topic" ? { cron: "", zone: "" } : key === "cron" ? { topic: "" } : {};
    set((current) => ({ ...current, ...(value.trim() ? opposite : {}), [key]: value }));
  }
  return { fields, set, change, pending, failed, confirm, setConfirm, id, write };
}
