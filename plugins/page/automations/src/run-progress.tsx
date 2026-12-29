import { localization, messages } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import {
  ownerPresentation,
  staticCollection,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiComponentType,
  type UiDependencyViewProps,
  type UiDependencyNode,
  type UiProgressBreakdownProps,
  type UiProgressMetric,
  type UiProgressSegment,
  type UiRecordInspectorProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { RunProgressSnapshot, TokenUsageRow } from "./run-progress-model.ts";

interface RunProgressProps {
  readonly context: UiComponentContext;
  readonly snapshot: RunProgressSnapshot;
  readonly runsHref: string;
  readonly onStart?: () => void;
  readonly onStop?: () => void;
  readonly onRestart?: () => void;
}

function tokenFields() {
  return [
    { key: "provider", label: t("token-provider") },
    { key: "model", label: t("token-model") },
    { key: "inputTokens", label: t("token-input") },
    { key: "outputTokens", label: t("token-output") },
    { key: "cacheReadTokens", label: t("token-cache-read") },
    { key: "cacheWriteTokens", label: t("token-cache-write") },
    { key: "totalTokens", label: t("token-total") },
  ] satisfies readonly { key: keyof TokenUsageRow; label: string }[];
}

function runAction({ snapshot, onStart, onStop, onRestart }: RunProgressProps) {
  const run = snapshot.run;
  if (!run) return { callback: onStart, label: t("start") };
  if (run.status === "queued" || run.status === "running") return { callback: onStop, label: t("stop-run") };
  return { callback: onRestart, label: t("restart-run") };
}

function snapshotIsActive({ run }: RunProgressSnapshot): boolean {
  return run?.status === "queued" || run?.status === "running";
}

function InspectorActions(props: RunProgressProps): ReactElement {
  const { context, runsHref } = props;
  const Button = context.component<UiButtonProps>("ui.button");
  const { callback, label } = runAction(props);
  return (
    <>
      <Button href={runsHref} variant="outline">
        {t("all-runs")}
      </Button>
      {callback ? (
        <Button type="button" variant={snapshotIsActive(props.snapshot) ? "outline" : "default"} onClick={callback}>
          {label}
        </Button>
      ) : null}
    </>
  );
}

function presentationLabel(op: Parameters<typeof ownerPresentation>[0]): string | undefined {
  const source = ownerPresentation(op);
  if (!source) return op.collection?.label;
  const lang = localization()?.language().split("-")[0] ?? "en";
  const dict = source.locales[lang] ?? source.locales.en;
  const key = dict?.["label"] !== undefined ? "label" : dict?.["menu"] !== undefined ? "menu" : undefined;
  return key ? messages(source.namespace, source.locales)(key) : op.collection?.label;
}
function localizedEntityLabel(ctx: UiComponentContext, kind: string): string | undefined {
  if (!kind) return undefined;
  const op =
    ctx.operations.find((item) => item.entityKind === kind && item.name.endsWith(".list")) ??
    ctx.operations.find((item) => item.entityKind === kind && item.collection);
  return op ? presentationLabel(op) : undefined;
}
const cleanSourceLabel = (value: string) =>
  value
    .split(" · ")
    .filter((part) => !opaqueId.test(part) && !part.startsWith("/"))
    .join(" · ")
    .trim();
const triggerLabel = (trigger: string | undefined) =>
  trigger ? t(trigger === "manual" ? "row-manual" : trigger) : undefined;
function runMetadata(context: UiComponentContext, { run, selectedTypes, sources }: RunProgressSnapshot) {
  const typeLabels = selectedTypes
    ?.map((kind) => localizedEntityLabel(context, kind) ?? (kind.includes(".") ? undefined : kind))
    .filter((value): value is string => Boolean(value));
  const sourceLabels = sources?.map(cleanSourceLabel).filter(Boolean);
  return [
    ["initiator", t("initiator"), run?.initiator],
    ["trigger", t("trigger"), triggerLabel(run?.trigger)],
    ["types-group", t("types-group"), typeLabels?.join(", ")],
    ["run-sources", t("run-sources"), sourceLabels?.join(", ")],
  ] as const;
}

function runDates(run: RunProgressSnapshot["run"]) {
  const locale = localization()?.language() ?? "en";
  const date = (at: string | undefined) =>
    at && Number.isFinite(Date.parse(at))
      ? new Date(at).toLocaleString(locale, { timeZone: "Europe/Moscow" })
      : undefined;
  return [
    ["queued-at", t("queued-at"), date(run?.queuedAt)],
    ["started", t("started"), date(run?.startedAt)],
    ["finished-at", t("finished-at"), date(run?.finishedAt)],
  ] as const;
}

function runFacts(context: UiComponentContext, snapshot: RunProgressSnapshot): UiProgressMetric[] {
  const { run } = snapshot;
  const Button = context.component<UiButtonProps>("ui.button");
  const facts = [...runMetadata(context, snapshot), ...runDates(run)].flatMap(([id, label, value]) =>
    value ? [{ id, label, value }] : [],
  );
  if (!run) return facts;
  return [
    identifierFact(Button, "run-id", "copy-run-id", run.runId),
    ...facts,
    ...(run.ruleRevision ? [identifierFact(Button, "rule-revision", "copy-rule-revision", run.ruleRevision)] : []),
  ];
}

const opaqueId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

function identifierFact(
  Button: UiComponentType<UiButtonProps>,
  id: "run-id" | "rule-revision",
  label: "copy-run-id" | "copy-rule-revision",
  value: string,
): UiProgressMetric {
  return {
    id,
    label: t(id),
    value: (
      <span className="inline-flex flex-wrap items-center gap-1">
        {opaqueId.test(value) ? null : value}
        <Button variant="ghost" size="icon-sm" copyValue={value} aria-label={t(label)} />
      </span>
    ),
  };
}

function RunInspector(props: RunProgressProps): ReactElement {
  const { context, snapshot } = props;
  const Inspector = context.component<UiRecordInspectorProps>("ui.record-inspector");
  const run = snapshot.run;
  return (
    <Inspector
      title={snapshot.title}
      {...(run ? { badge: t(run.status) } : {})}
      facts={runFacts(context, snapshot)}
      actions={<InspectorActions {...props} />}
    />
  );
}

function TokenUsage({ context, snapshot }: RunProgressProps): ReactElement | null {
  if (!snapshot.usage?.length) return null;
  const Card = context.component("ui.card");
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const fields = tokenFields();
  const columns = fields.map(({ key }) => key);
  const rows = snapshot.usage.map((row) =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value ?? t("no-data")])),
  );
  const collection = staticCollection({ entityKind: "page", id: "run-token-usage" }, rows, fields);
  const maxTokens = snapshot.budget?.maxTokens;
  return (
    <Card
      title={t("token-usage")}
      meta={maxTokens === undefined ? undefined : t("token-budget", { value: String(maxTokens) })}
      content={
        <Collection
          {...collection}
          data={{ ...collection.data, view: { columns } }}
          mobileColumns={columns}
          empty={{ title: t("no-data") }}
        />
      }
    />
  );
}

function planStatusLabels() {
  return {
    pending: t("plan-pending"),
    waiting: t("plan-waiting"),
    running: t("plan-running"),
    done: t("plan-done"),
    skipped: t("plan-skipped"),
    failed: t("plan-failed"),
  };
}

function explainRunError(error: string, fallback: "run-error" | "run-step-error"): string {
  return error === "AI or required graph read permission unavailable (ai.use / graph.read)"
    ? t("permission-error")
    : t(fallback);
}

const COUNTS_SUMMARY = /^(\d+)\s+nodes?,\s+(\d+)\s+edges?$/i;
const SUMMARY_COUNTER_KEYS = {
  created: "count-created",
  updated: "count-updated",
  deleted: "count-deleted",
  fresh: "count-fresh",
  skipped: "count-skipped",
  failed: "count-failed",
} as const;
const SUMMARY_COUNTER_ITEM = /^(created|updated|deleted|fresh|skipped|failed)\s*:?\s+(\d+)$/i;
function localizeCounterList(summary: string): string | undefined {
  const parts = summary
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;
  const translated: string[] = [];
  for (const part of parts) {
    const match = SUMMARY_COUNTER_ITEM.exec(part);
    const rawKey = match?.[1]?.toLowerCase() as keyof typeof SUMMARY_COUNTER_KEYS | undefined;
    const count = match?.[2];
    if (!rawKey || !count) return undefined;
    translated.push(`${t(SUMMARY_COUNTER_KEYS[rawKey])}: ${count}`);
  }
  return translated.join(", ");
}
function localizeSummary(summary: string): string {
  const match = COUNTS_SUMMARY.exec(summary);
  if (match) return t("step-summary", { nodes: match[1] ?? "0", edges: match[2] ?? "0" });
  return localizeCounterList(summary) ?? summary;
}
const isRawStepTitle = (node: UiDependencyNode): boolean =>
  opaqueId.test(node.title) ||
  (Boolean(node.kind) && node.kind.includes(".") && node.title.includes(node.kind)) ||
  (Boolean(node.pluginName) && node.title.includes(" · ") && node.title.includes(node.pluginName));
const cleanUnit = (unit: string | undefined) => (unit && !opaqueId.test(unit) && !unit.includes("/") ? unit : "");
function nodePresentation(context: UiComponentContext, node: UiDependencyNode) {
  const kindLabel = localizedEntityLabel(context, node.kind);
  if (kindLabel) return { title: kindLabel, kind: "", unit: "", pluginName: "" };
  const unit = cleanUnit(node.unit);
  if (isRawStepTitle(node)) return { title: t("run-step-fallback"), kind: "", unit, pluginName: "" };
  return unit !== node.unit ? { unit } : {};
}
function localizePlanNode(context: UiComponentContext, node: UiDependencyNode): UiDependencyNode {
  const { summary, error, skipReason, ...rest } = node;
  const localizedSummary = summary ? localizeSummary(summary) : undefined;
  if (node.reason === "gap" && node.pluginName === "Agent gap fill") {
    return {
      ...rest,
      title: t("gap-fill-step"),
      kind: "",
      unit: "",
      pluginName: "",
      ...nodeOutcome(localizedSummary, error, skipReason),
    };
  }
  const outcome = nodeOutcome(localizedSummary, error, skipReason);
  return { ...rest, ...nodePresentation(context, node), ...outcome };
}

function nodeOutcome(summary?: string, error?: string, skipReason?: string) {
  if (error) return { error: explainRunError(error, "run-step-error") };
  if (skipReason) {
    return { skipReason: t(skipReason === "cancelled" ? "step-cancelled" : "step-dependency-unavailable") };
  }
  return summary ? { summary } : {};
}

function RunPlan({ context, snapshot }: RunProgressProps): ReactElement {
  const Card = context.component("ui.card");
  const nodes = (snapshot.nodes ?? []).map((node) => localizePlanNode(context, node));
  const status = snapshot.run?.status;
  const title = t(status && status !== "queued" && status !== "running" ? "run-final-plan" : "run-plan");
  if (context.hasReactComponent?.("ui.dependency-view")) {
    const DependencyView = context.component<UiDependencyViewProps>("ui.dependency-view");
    return <Card title={title} content={<DependencyView nodes={nodes} defaultView="responsive" />} />;
  }
  const labels = planStatusLabels();
  return (
    <Card
      title={title}
      items={nodes.map((node) => ({
        label: node.title,
        meta: node.pluginName,
        badge: labels[node.status],
        description: [node.summary, node.error, node.skipReason].filter(Boolean).join(" · "),
      }))}
      emptyMessage={t("no-data")}
    />
  );
}

function counterLabels() {
  return {
    created: t("count-created"),
    updated: t("count-updated"),
    deleted: t("count-deleted"),
    skipped: t("count-skipped"),
    failed: t("count-failed"),
  } as const;
}

function RunCounters({ context, snapshot }: RunProgressProps): ReactElement | null {
  const Breakdown = context.component<UiProgressBreakdownProps>("ui.progress-breakdown");
  const { counters } = snapshot;
  if (!snapshot.run && !counters) return null;
  const labels = counterLabels();
  const segments: UiProgressSegment[] = (Object.keys(labels) as (keyof typeof labels)[]).map((key) => ({
    id: key,
    label: labels[key],
    value: String(counters?.[key] ?? (snapshot.run?.status === "queued" ? 0 : t("no-data"))),
  }));
  return <Breakdown segments={segments} />;
}

export function RunProgress(props: RunProgressProps): ReactElement {
  const { context, snapshot } = props;
  const Alert = context.component("ui.alert");
  const Card = context.component("ui.card");
  const LogCollection = context.component<UiCollectionViewProps>("ui.collection-view");
  const logRows = snapshot.logs?.map((entry) => ({ ...entry })) ?? [];
  const journal = staticCollection({ entityKind: "page", id: "run-log" }, logRows, []);
  return (
    <>
      <RunInspector {...props} />
      {snapshot.run?.error ? <Alert variant="problem">{explainRunError(snapshot.run.error, "run-error")}</Alert> : null}
      <RunCounters {...props} />
      <RunPlan {...props} />
      <TokenUsage {...props} />
      <Card
        title={t("run-log")}
        content={logRows.length ? <LogCollection {...journal} presentation="log" /> : undefined}
        description={logRows.length ? undefined : t("no-data")}
      />
    </>
  );
}
