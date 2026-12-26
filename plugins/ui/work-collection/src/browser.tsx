import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiWorkCollectionProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function WorkHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkCollectionProps;
}): ReactElement | null {
  if (!raw.title && !raw.description && !raw.actions) return null;
  const PageHeader = context.component("ui.page-header");
  return (
    <PageHeader
      variant="section"
      title={raw.title ?? t("work")}
      {...(raw.description ? { description: raw.description } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

export default function WorkCollectionPlugin({
  context,
  props,
}: UiReactComponentProps<UiWorkCollectionProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiWorkCollectionProps;
  const CollectionView = context.component<UiCollectionViewProps>("ui.collection-view");
  return (
    <section
      data-testid={raw.testId ?? "work-collection"}
      className={cn("ui-work-collection flex min-w-0 flex-col gap-3", raw.className)}
    >
      <WorkHeader context={context} raw={raw} />
      <CollectionView {...raw.collection} />
      {raw.children as ReactNode}
    </section>
  );
}
