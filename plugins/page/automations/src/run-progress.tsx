import { localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import {
  staticCollection,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiCollectionViewProps,
  type UiDependencyViewProps,
  type UiPageHeaderProps,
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

function RunProgressHeader(props: RunProgressProps): ReactElement {
  const { context, snapshot, runsHref } = props;
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  const run = snapshot.run;
  const { callback, label } = runAction(props);
  return (
    <Header
      title={snapshot.title}
      badge={run ? <Badge variant="outline">{t(run.status)}</Badge> : undefined}
      actions={
        <>
          <Button href={runsHref} variant="outline">
            {t("all-runs")}
          </Button>
          {callback ? (
            <Button type="button" onClick={callback}>
              {label}
            </Button>
          ) : null}
        </>
      }
    />
  );
}

function runMetadata({ run, selectedTypes, sources }: RunProgressSnapshot) {
  return [
    ["initiator", t("initiator"), run?.initiator],
    ["trigger", t("trigger"), run?.trigger && t(run.trigger === "manual" ? "row-manual" : run.trigger)],
    ["types-group", t("types-group"), selectedTypes?.join(", ")],
    ["run-sources", t("run-sources"), sources?.join(", ")],
    ["rule-revision", t("rule-revision"), run?.ruleRevision],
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

function RunFacts({ context, snapshot }: RunProgressProps): ReactElement {
  const { run } = snapshot;
  const Facts = context.component("ui.definition-list");
  const Button = context.component<UiButtonProps>("ui.button");
  const facts = [...runMetadata(snapshot), ...runDates(run)].flatMap(([id, label, value]) =>
    value ? [{ id, label, value }] : [],
  );
  const idFact = run
    ? [
        {
          id: "run-id",
          label: t("run-id"),
          value: (
            <span className="inline-flex flex-wrap items-center gap-1">
              {run.runId}
              <Button variant="ghost" size="icon-sm" copyValue={run.runId} aria-label={t("copy-run-id")} />
            </span>
          ),
        },
      ]
    : [];
  return <Facts items={[...idFact, ...facts]} variant="compact" />;
}

function TokenUsage({ context, snapshot }: RunProgressProps): ReactElement {
  const Card = context.component("ui.card");
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const fields = tokenFields();
  const columns = fields.map(({ key }) => key);
  const rows =
    snapshot.usage?.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value ?? t("no-data")])),
    ) ?? [];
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

function RunPlan({ context, snapshot }: RunProgressProps): ReactElement {
  const Card = context.component("ui.card");
  const nodes = snapshot.nodes ?? [];
  if (context.hasReactComponent?.("ui.dependency-view")) {
    const DependencyView = context.component<UiDependencyViewProps>("ui.dependency-view");
    return <Card title={t("run-plan")} content={<DependencyView nodes={nodes} defaultView="responsive" />} />;
  }
  const labels = planStatusLabels();
  return (
    <Card
      title={t("run-plan")}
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

function RunCounters({ context, snapshot }: RunProgressProps): ReactElement | null {
  const Card = context.component("ui.card");
  const { counters } = snapshot;
  if (!counters) return null;
  const labels = {
    created: t("count-created"),
    updated: t("count-updated"),
    deleted: t("count-deleted"),
    fresh: t("count-fresh"),
    skipped: t("count-skipped"),
    failed: t("count-failed"),
  };
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
      {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
        <Card key={key} variant="tile" title={labels[key]} description={String(counters[key])} />
      ))}
    </div>
  );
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
      <RunProgressHeader {...props} />
      <RunFacts {...props} />
      {snapshot.run?.error ? <Alert variant="problem">{snapshot.run.error}</Alert> : null}
      <TokenUsage {...props} />
      <RunPlan {...props} />
      <RunCounters {...props} />
      <Card title={t("run-log")} content={<LogCollection {...journal} presentation="log" />} />
    </>
  );
}
