function identity<const Key extends string>(...keys: Key[]): Readonly<Record<Key, Key>> {
  return Object.fromEntries(keys.map((key) => [key, key])) as Record<Key, Key>;
}
function operations<const Prefix extends string, const Key extends string>(prefix: Prefix, ...keys: Key[]) {
  return Object.fromEntries(keys.map((key) => [key, `${prefix}.${key}`])) as Readonly<{
    [Name in Key]: `${Prefix}.${Name}`;
  }>;
}
export const fillWorkflow = {
  id: "fill-from-sources",
  name: "Fill from sources",
  titles: { en: "Fill from sources", ru: "Заполнение из источников" },
  operation: "fill.run",
  input: { source: {} },
} as const;

export const automations = {
  defaultWorkflow: { id: fillWorkflow.id, operation: fillWorkflow.operation, titles: fillWorkflow.titles },
  operations: {
    rule: operations("automation.rule", "list", "create", "update", "delete"),
    run: operations("automation.run", "list", "get", "start", "cancel"),
    schedule: { preview: "automation.schedule.preview" },
  },
  ruleFields: {
    id: "ruleId",
    ...identity("revision", "name", "enabled", "trigger", "operation", "input", "nextRunAt"),
  },
  triggerFields: identity("topic", "cron", "timeZone"),
  runFields: {
    id: "runId",
    ...identity("ruleId", "ruleRevision", "name", "queuedAt", "startedAt", "finishedAt", "status", "summary", "error"),
  },
  labels: { timeZone: "time-zone", ...identity("name", "topic", "cron", "operation", "input", "enabled", "paused") },
  runStatus: {
    labelKeys: {
      ...identity("queued", "running", "partial", "completed", "failed"),
      ...identity("cancelled", "skipped", "denied", "revoked", "unknown"),
    },
    cancellable: ["queued", "running"],
    variants: { completed: "code", partial: "key", failed: "attention", denied: "attention", revoked: "attention" },
    attention: ["partial", "failed", "denied", "revoked"],
  },
} as const;
