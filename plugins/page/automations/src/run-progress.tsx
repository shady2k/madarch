import { localization, messages } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import {
  ownerPresentation,
  staticCollection,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiDependencyNode,
  type UiDependencyViewProps,
  type UiDiagramFrameProps,
  type UiMetadataLineItem,
  type UiMetadataLineProps,
  type UiPageHeaderProps,
  type UiProgressBreakdownProps,
  type UiProgressSegment,
  type UiProgressSegmentTone,
  type UiSegmentedChoiceProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { buildPlanMermaid, planDiagramNodeId } from "./run-plan-diagram.ts";
import type { RunProgressSnapshot, TokenUsageRow } from "./run-progress-model.ts";

interface RunProgressProps {
  readonly context: UiComponentContext;
  readonly snapshot: RunProgressSnapshot;
  readonly runsHref: string;
  readonly onStart?: () => void;
  readonly onStop?: () => void;
  readonly onRestart?: () => void;
}

type RunStatus = NonNullable<RunProgressSnapshot["run"]>["status"];
type PlanView = "diagram" | "list";

const STATUS_BADGE_VARIANT: Readonly<Record<RunStatus, UiBadgeVariant>> = {
  queued: "neutral",
  running: "proc",
  completed: "code",
  partial: "key",
  failed: "attention",
  cancelled: "neutral",
  skipped: "neutral",
  denied: "attention",
  revoked: "attention",
  unknown: "neutral",
};

const opaqueId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

function compactId(value: string): string {
  return opaqueId.test(value) ? value.slice(0, 8) : value;
}

function isMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  const query = "(max-width: 699px)";
  return typeof window.matchMedia === "function" ? window.matchMedia(query).matches : window.innerWidth < 700;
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

function HeaderActions(props: RunProgressProps): ReactElement {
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

function StatusBadge({
  context,
  status,
}: {
  readonly context: UiComponentContext;
  readonly status: RunStatus;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant={STATUS_BADGE_VARIANT[status]} status>
      <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {t(status)}
    </Badge>
  );
}

function pickLabelKey(dict: Readonly<Record<string, string>> | undefined): "label" | "menu" | undefined {
  if (dict?.["label"] !== undefined) return "label";
  return dict?.["menu"] !== undefined ? "menu" : undefined;
}

function presentationLabel(op: Parameters<typeof ownerPresentation>[0]): string | undefined {
  const source = ownerPresentation(op);
  const fallback = op.collection?.label;
  if (!source) return fallback;
  const lang = localization()?.language().split("-")[0] ?? "en";
  const key = pickLabelKey(source.locales[lang] ?? source.locales.en);
  return key ? messages(source.namespace, source.locales)(key) : fallback;
}

function localizedEntityLabel(ctx: UiComponentContext, kind: string): string | undefined {
  if (!kind) return undefined;
  const op =
    ctx.operations.find((item) => item.entityKind === kind && item.entityType !== undefined && item.collection) ??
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

function formatTimestamp(at: string | undefined): string | undefined {
  if (!at || !Number.isFinite(Date.parse(at))) return undefined;
  const locale = localization()?.language() ?? "en";
  return new Date(at).toLocaleString(locale, { timeZone: "Europe/Moscow" });
}

function identityMetadata(context: UiComponentContext, run: RunProgressSnapshot["run"]): UiMetadataLineItem[] {
  const Button = context.component<UiButtonProps>("ui.button");
  const items: UiMetadataLineItem[] = [];
  if (run?.runId) {
    items.push({
      id: "run-id",
      label: "",
      value: (
        <span className="inline-flex items-center gap-1 font-mono text-meta text-secondary">
          {compactId(run.runId)}
          <Button variant="ghost" size="icon-sm" copyValue={run.runId} aria-label={t("copy-run-id")} />
        </span>
      ),
    });
  }
  if (run?.ruleRevision) {
    items.push({
      id: "rule-revision",
      label: "",
      value: (
        <span className="inline-flex items-center gap-1" title={run.ruleRevision}>
          {t("rule-revision-short", { value: compactId(run.ruleRevision) })}
          <Button variant="ghost" size="icon-sm" copyValue={run.ruleRevision} aria-label={t("copy-rule-revision")} />
        </span>
      ),
    });
  }
  return items;
}

function timingMetadata(run: RunProgressSnapshot["run"]): UiMetadataLineItem[] {
  const items: UiMetadataLineItem[] = [];
  const started = formatTimestamp(run?.startedAt);
  const queued = !started ? formatTimestamp(run?.queuedAt) : undefined;
  if (started) items.push({ id: "started", label: t("started"), value: started });
  if (queued) items.push({ id: "queued-at", label: t("queued-at"), value: queued });
  const finished = formatTimestamp(run?.finishedAt);
  if (finished) items.push({ id: "finished-at", label: t("finished-at"), value: finished });
  return items;
}

function typeLabelList(context: UiComponentContext, selectedTypes: RunProgressSnapshot["selectedTypes"]): string[] {
  return (
    selectedTypes
      ?.map((kind) => localizedEntityLabel(context, kind) ?? (kind.includes(".") ? undefined : kind))
      .filter((value): value is string => Boolean(value)) ?? []
  );
}

function optionalItem(id: string, label: string, value: string | undefined): UiMetadataLineItem[] {
  return value ? [{ id, label, value }] : [];
}

function triggerItems(run: RunProgressSnapshot["run"]): UiMetadataLineItem[] {
  const trigger = triggerLabel(run?.trigger);
  const initiator = run?.initiator;
  const redundant = Boolean(trigger && initiator?.toLowerCase().includes(trigger.toLowerCase()));
  return [
    ...optionalItem("trigger", t("trigger"), redundant ? undefined : trigger),
    ...optionalItem("initiator", "", initiator !== trigger ? initiator : undefined),
  ];
}

function contextMetadata(context: UiComponentContext, snapshot: RunProgressSnapshot): UiMetadataLineItem[] {
  const sourceText = snapshot.sources?.map(cleanSourceLabel).filter(Boolean).join(", ") || undefined;
  const typeText = typeLabelList(context, snapshot.selectedTypes).join(", ") || undefined;
  return [
    ...triggerItems(snapshot.run),
    ...optionalItem("run-sources", t("run-sources"), sourceText),
    ...optionalItem("types-group", t("types-group"), typeText),
  ];
}

function buildMetadataItems(context: UiComponentContext, snapshot: RunProgressSnapshot): UiMetadataLineItem[] {
  return [
    ...identityMetadata(context, snapshot.run),
    ...timingMetadata(snapshot.run),
    ...contextMetadata(context, snapshot),
  ];
}

function RunHeader(props: RunProgressProps): ReactElement {
  const { context, snapshot } = props;
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const items = buildMetadataItems(context, snapshot);
  const MetadataLine = context.component<UiMetadataLineProps>("ui.metadata-line");
  const metadata = items.length ? (
    <MetadataLine
      items={items}
      className="text-meta text-muted [&_.ui-metadata-line-item:not(:last-child)]:after:ml-3 [&_.ui-metadata-line-item:not(:last-child)]:after:content-['·'] [&_.ui-metadata-line-item:not(:last-child)]:after:opacity-50"
    />
  ) : undefined;

  return (
    <PageHeader
      className="!mb-0"
      title={snapshot.title}
      {...(snapshot.run ? { badge: <StatusBadge context={context} status={snapshot.run.status} /> } : {})}
      {...(metadata ? { metadata } : {})}
      actions={<HeaderActions {...props} />}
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

function planStatusLabels(): Readonly<Record<UiDependencyNode["status"], string>> {
  return {
    pending: t("plan-pending"),
    waiting: t("plan-waiting"),
    running: t("plan-running"),
    done: t("plan-done"),
    skipped: t("plan-skipped"),
    failed: t("plan-failed"),
  };
}

function planReasonLabels(): Readonly<Record<UiDependencyNode["reason"], string>> {
  return {
    selected: t("plan-reason-selected"),
    dependency: t("plan-diagram-dependency"),
    gap: t("plan-diagram-gap"),
    split: t("plan-diagram-split"),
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

function nodeOutcome(summary?: string, error?: string, skipReason?: string) {
  if (error) return { error: explainRunError(error, "run-step-error") };
  if (skipReason) {
    return { skipReason: t(skipReason === "cancelled" ? "step-cancelled" : "step-dependency-unavailable") };
  }
  return summary ? { summary } : {};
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

const PLAN_MODES: readonly { readonly id: PlanView; readonly key: "diagram-view" | "list-view" }[] = [
  { id: "diagram", key: "diagram-view" },
  { id: "list", key: "list-view" },
];

function PlanViewSwitch({
  context,
  view,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly view: PlanView;
  readonly onChange: (next: PlanView) => void;
}): ReactElement {
  const Segmented = context.component<UiSegmentedChoiceProps>("ui.segmented-choice");
  return (
    <Segmented
      label={t("plan-views")}
      value={view}
      options={PLAN_MODES.map(({ id, key }) => ({ value: id, label: t(key) }))}
      onChange={(next) => {
        if (next === "diagram" || next === "list") onChange(next);
      }}
      size="compact"
      testId="plan-view"
      className="shrink-0"
    />
  );
}

function RunPlanBody({
  context,
  title,
  nodes,
  showDiagram,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly nodes: readonly UiDependencyNode[];
  readonly showDiagram: boolean;
}): ReactElement {
  return showDiagram ? (
    <InteractiveRunPlan context={context} title={title} nodes={nodes} />
  ) : (
    <RunPlanList context={context} nodes={nodes} />
  );
}

function InteractiveRunPlan({
  context,
  title,
  nodes,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly nodes: readonly UiDependencyNode[];
}): ReactElement {
  const [selectedId, setSelectedId] = useState<string>();
  const DiagramFrame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  const source = buildPlanMermaid(nodes, { status: planStatusLabels(), reason: planReasonLabels() });
  const selected = nodes.find((node) => node.id === selectedId);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="run-plan-diagram">
      <DiagramFrame
        title={title}
        format="mermaid"
        source={source}
        onActivate={({ type, id }) => {
          if (type !== "node") return;
          const node = nodes.find((_, index) => planDiagramNodeId(index) === id);
          if (node) setSelectedId(node.id);
        }}
      />
      {selected ? <RunPlanList context={context} nodes={[selected]} /> : null}
      <p className="m-0 text-meta text-muted">{t("plan-legend")}</p>
    </div>
  );
}

function RunPlanList({
  context,
  nodes,
}: {
  readonly context: UiComponentContext;
  readonly nodes: readonly UiDependencyNode[];
}): ReactElement {
  const labels = planStatusLabels();
  const Card = context.component("ui.card");
  if (!nodes.length) return <Card description={t("no-data")} />;
  if (context.hasReactComponent?.("ui.dependency-view") === true) {
    const DependencyView = context.component<UiDependencyViewProps>("ui.dependency-view");
    return <Card content={<DependencyView nodes={nodes} />} />;
  }
  return (
    <Card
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

function planTitle(status: RunStatus | undefined): string {
  const finished = Boolean(status && status !== "queued" && status !== "running");
  return t(finished ? "run-final-plan" : "run-plan");
}

function RunPlan({ context, snapshot }: RunProgressProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const nodes = (snapshot.nodes ?? []).map((node) => localizePlanNode(context, node));
  const title = planTitle(snapshot.run?.status);
  const canToggle = context.hasReactComponent?.("ui.diagram-frame") === true && nodes.length > 0;
  const [view, setView] = useState<PlanView>(() => (isMobileViewport() ? "list" : "diagram"));
  useEffect(() => {
    if (isMobileViewport()) setView("list");
  }, []);
  const actions = canToggle ? <PlanViewSwitch context={context} view={view} onChange={setView} /> : undefined;
  return (
    <section className="flex min-w-0 flex-col gap-3" data-testid="run-plan-section">
      <PageHeader
        variant="section"
        titleStyle="sans"
        title={title}
        className="!mb-0"
        {...(actions ? { actions } : {})}
      />
      <RunPlanBody context={context} title={title} nodes={nodes} showDiagram={canToggle && view === "diagram"} />
    </section>
  );
}

type CounterKey = "created" | "updated" | "deleted" | "skipped" | "failed";

function counterTone(key: CounterKey, value: number | undefined): UiProgressSegmentTone {
  if (!value || value <= 0) return "neutral";
  if (key === "created") return "positive";
  if (key === "updated") return "accent";
  if (key === "deleted" || key === "failed") return "danger";
  return "neutral";
}

function counterDisplayValue(key: CounterKey, raw: number | undefined, isQueued: boolean): string {
  if (raw === undefined) return isQueued ? "0" : t("no-data");
  if (key === "created" && raw > 0) return `+${String(raw)}`;
  return String(raw);
}

function RunCounters({ context, snapshot }: RunProgressProps): ReactElement | null {
  const Breakdown = context.component<UiProgressBreakdownProps>("ui.progress-breakdown");
  const { counters } = snapshot;
  if (!snapshot.run && !counters) return null;
  const isQueued = snapshot.run?.status === "queued";
  const labels: Readonly<Record<CounterKey, string>> = {
    created: t("count-created"),
    updated: t("count-updated"),
    deleted: t("count-deleted"),
    skipped: t("count-skipped"),
    failed: t("count-failed"),
  };
  const segments: UiProgressSegment[] = (Object.keys(labels) as CounterKey[]).map((key) => {
    const raw = counters?.[key];
    return {
      id: key,
      label: labels[key],
      value: counterDisplayValue(key, raw, isQueued),
      tone: counterTone(key, raw),
    };
  });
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
    <div className="flex min-w-0 flex-col gap-6" data-testid="run-progress">
      <RunHeader {...props} />
      {snapshot.run?.error ? <Alert variant="problem">{explainRunError(snapshot.run.error, "run-error")}</Alert> : null}
      <RunCounters {...props} />
      <RunPlan {...props} />
      <TokenUsage {...props} />
      <Card
        title={t("run-log")}
        content={logRows.length ? <LogCollection {...journal} presentation="log" /> : undefined}
        description={logRows.length ? undefined : t("no-data")}
      />
    </div>
  );
}
