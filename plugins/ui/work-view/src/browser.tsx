import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiStageItem,
  type UiStageListProps,
  type UiWorkCollectionProps,
  type UiWorkViewProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function WorkSummary({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkViewProps;
}): ReactElement | null {
  const PageHeader = context.component("ui.page-header");
  if (!raw.title && !raw.description && !raw.actions) return null;
  return (
    <PageHeader
      title={raw.title ?? t("work")}
      {...(raw.description ? { description: raw.description } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

function WorkStages({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkViewProps;
}): ReactElement | null {
  const stages: readonly UiStageItem[] = raw.stages ?? [];
  if (!stages.length) return null;
  const StageList = context.component<UiStageListProps>("ui.stage-list");
  return (
    <StageList
      items={stages}
      label={raw.stageLabel ?? t("stages")}
      {...(raw.selectedStage !== undefined ? { selected: raw.selectedStage } : {})}
      {...(raw.onSelectStage ? { onSelect: raw.onSelectStage } : {})}
    />
  );
}

function WorkItems({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkViewProps;
}): ReactElement | null {
  if (!raw.collection) return null;
  const WorkCollection = context.component<UiWorkCollectionProps>("ui.work-collection");
  return (
    <WorkCollection collection={raw.collection} {...(raw.collectionTitle ? { title: raw.collectionTitle } : {})} />
  );
}

export default function WorkViewPlugin({ context, props }: UiReactComponentProps<UiWorkViewProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiWorkViewProps;
  return (
    <section
      data-testid={raw.testId ?? "work-view"}
      className={cn("ui-work-view flex min-w-0 flex-col gap-4", raw.className)}
    >
      <WorkSummary context={context} raw={raw} />
      {raw.summary as ReactNode}
      <WorkStages context={context} raw={raw} />
      <WorkItems context={context} raw={raw} />
      {raw.details as ReactNode}
      {raw.children as ReactNode}
    </section>
  );
}
