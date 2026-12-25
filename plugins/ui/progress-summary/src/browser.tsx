import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiComponentContext,
  type UiProgressMetric,
  type UiProgressSummaryProps,
  type UiProgressValue,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function ratioOf(progress: UiProgressValue): number {
  if (!Number.isFinite(progress.max) || progress.max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((progress.value / progress.max) * 100)));
}

function ProgressScale({
  context,
  progress,
}: {
  readonly context: UiComponentContext;
  readonly progress: UiProgressValue;
}): ReactElement {
  const percent = ratioOf(progress);
  const label = progress.label ?? t("percent", { value: String(percent) });
  const fallback = (): ReactNode => (
    <p className="m-0 text-small text-secondary">
      {label} · {String(progress.value)} / {String(progress.max)}
    </p>
  );
  const Charts = context.component("ui.charts");
  return <Charts kind="progress" max={progress.max} rows={[{ label, value: progress.value }]} fallback={fallback} />;
}

function MetricCard({
  context,
  metric,
}: {
  readonly context: UiComponentContext;
  readonly metric: UiProgressMetric;
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card
      variant="tile"
      title={metric.label}
      description={metric.hint ? `${String(metric.value)} · ${metric.hint}` : String(metric.value)}
    />
  );
}

function SummaryMetrics({
  context,
  metrics,
}: {
  readonly context: UiComponentContext;
  readonly metrics: readonly UiProgressMetric[];
}): ReactElement {
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {metrics.map((metric, index) => (
        <MetricCard key={metric.id ?? String(index)} context={context} metric={metric} />
      ))}
    </div>
  );
}

function SummaryHeader({
  context,
  raw,
  subtitle,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiProgressSummaryProps;
  readonly subtitle: string | undefined;
}): ReactElement {
  const PageHeader = context.component("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <PageHeader
      variant="section"
      title={raw.title}
      {...(subtitle ? { description: subtitle } : {})}
      {...(raw.status ? { badge: <Badge variant="outline">{raw.status}</Badge> } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

function SummaryValue({ value }: { readonly value: unknown }): ReactElement {
  return <p className="m-0 font-serif text-title text-ink">{value as ReactNode}</p>;
}

function SummaryExtras({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiProgressSummaryProps;
}): ReactElement {
  return (
    <>
      {raw.value !== undefined ? <SummaryValue value={raw.value} /> : null}
      {raw.progress ? <ProgressScale context={context} progress={raw.progress} /> : null}
      {raw.metrics?.length ? <SummaryMetrics context={context} metrics={raw.metrics} /> : null}
      {raw.children as ReactNode}
    </>
  );
}

export default function ProgressSummaryPlugin({
  context,
  props,
}: UiReactComponentProps<UiProgressSummaryProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiProgressSummaryProps;
  return (
    <section
      data-testid={raw.testId ?? "progress-summary"}
      className={cn("ui-progress-summary flex min-w-0 flex-col gap-3", raw.className)}
    >
      <SummaryHeader context={context} raw={raw} subtitle={raw.description ?? raw.valueLabel} />
      <SummaryExtras context={context} raw={raw} />
    </section>
  );
}
