import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiComponentContext,
  type UiProgressMetric,
  type UiProgressSummaryProps,
  type UiRecordInspectorProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function InspectorHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordInspectorProps;
}): ReactElement {
  const PageHeader = context.component("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <PageHeader
      title={raw.title}
      {...(raw.subtitle ? { description: raw.subtitle } : {})}
      {...(raw.badge ? { badge: <Badge variant="outline">{raw.badge}</Badge> } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

function InspectorFacts({
  context,
  facts,
}: {
  readonly context: UiComponentContext;
  readonly facts: readonly UiProgressMetric[];
}): ReactElement | null {
  if (!facts.length) return null;
  const DefinitionList = context.component("ui.definition-list");
  return (
    <DefinitionList
      variant="compact"
      items={facts.map((fact, index) => ({
        id: fact.id ?? String(index),
        label: fact.label,
        value: fact.value as ReactNode,
      }))}
    />
  );
}

function InspectorProgress({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordInspectorProps;
}): ReactElement | null {
  if (!raw.progress) return null;
  const Summary = context.component<UiProgressSummaryProps>("ui.progress-summary");
  return <Summary title={t("progress")} progress={raw.progress} />;
}

function InspectorSource({
  context,
  source,
}: {
  readonly context: UiComponentContext;
  readonly source: unknown;
}): ReactElement | null {
  if (source === undefined || source === null) return null;
  const Card = context.component("ui.card");
  return (
    <Card title={t("source")} variant="reading">
      {source as ReactNode}
    </Card>
  );
}

export default function RecordInspectorPlugin({
  context,
  props,
}: UiReactComponentProps<UiRecordInspectorProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiRecordInspectorProps;
  const facts = raw.facts ?? [];
  return (
    <div
      data-testid={raw.testId ?? "record-inspector"}
      className={cn("ui-record-inspector flex min-w-0 flex-col gap-3", raw.className)}
    >
      <InspectorHeader context={context} raw={raw} />
      <InspectorFacts context={context} facts={facts} />
      <InspectorProgress context={context} raw={raw} />
      <InspectorSource context={context} source={raw.source} />
      {raw.children as ReactNode}
    </div>
  );
}
