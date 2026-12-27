import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiEventFeedProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function EventHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEventFeedProps;
}): ReactElement | null {
  if (raw.embedded) return null;
  if (!raw.title && !raw.description && !raw.actions) return null;
  const PageHeader = context.component("ui.page-header");
  return (
    <PageHeader
      title={raw.title ?? t("events")}
      {...(raw.description ? { description: raw.description } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

function FeedNotices({ raw }: { readonly raw: UiEventFeedProps }): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {raw.notice as ReactNode}
      {raw.children as ReactNode}
    </div>
  );
}

export default function EventFeedPlugin({ context, props }: UiReactComponentProps<UiEventFeedProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEventFeedProps;
  const CollectionView = context.component<UiCollectionViewProps>("ui.collection-view");
  const panelProps = raw.filters !== undefined ? { filterPanel: raw.filters } : {};
  return (
    <section
      data-testid={raw.testId ?? "event-feed"}
      className={cn("ui-event-feed flex min-w-0 flex-col gap-3", raw.className)}
    >
      <EventHeader context={context} raw={raw} />
      <FeedNotices raw={raw} />
      <CollectionView {...raw.collection} {...panelProps} />
    </section>
  );
}
