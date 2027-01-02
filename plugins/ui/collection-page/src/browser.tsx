import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionMessageProps,
  type UiCollectionPageProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function CollectionHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionPageProps;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!raw.title) return null;
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      title={raw.title}
      {...(raw.description ? { description: raw.description } : {})}
      {...(raw.titleStyle ? { titleStyle: raw.titleStyle } : {})}
      {...(raw.inlineActions ? { inlineActions: raw.inlineActions } : {})}
      {...(raw.badge !== undefined ? { badge: raw.badge } : {})}
      {...(raw.actions !== undefined ? { actions: raw.actions } : {})}
      className="!mb-0"
    />
  );
}

function RecordsSlot({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionPageProps;
}): ReactNode {
  const records = raw.records ?? raw.children;
  if (records !== undefined) return records as ReactNode;
  const empty = str(raw.emptyMessage);
  if (!empty) return null;
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  return <Message kind="empty" text={empty} />;
}

export default function CollectionPagePlugin({
  context,
  props,
}: UiReactComponentProps<UiCollectionPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCollectionPageProps;
  const className = cn("ui-collection-page flex min-w-0 flex-col gap-4", raw.className);
  const hasNavigation = raw.navigation !== undefined;
  const contentClass = hasNavigation
    ? "grid min-w-0 grid-cols-1 items-start gap-y-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:gap-x-5"
    : "flex min-w-0 flex-col gap-4";
  return (
    <section data-testid={str(raw.testId) ?? "collection-page"} className={className}>
      <CollectionHeader context={context} raw={raw} />
      {raw.modes !== undefined ? (
        <div data-slot="modes" className="min-w-0">
          {raw.modes as ReactNode}
        </div>
      ) : null}
      <div data-slot="content" className={contentClass}>
        {raw.tools !== undefined ? (
          <div data-slot="tools" className={hasNavigation ? "min-w-0 min-[1180px]:col-span-2" : "min-w-0"}>
            {raw.tools as ReactNode}
          </div>
        ) : null}
        {hasNavigation ? (
          <div data-slot="navigation" className="min-w-0 min-[1180px]:col-start-1 min-[1180px]:row-start-2">
            {raw.navigation as ReactNode}
          </div>
        ) : null}
        <div
          data-slot="records"
          className={hasNavigation ? "min-w-0 min-[1180px]:col-start-2 min-[1180px]:row-start-2" : "min-w-0"}
        >
          <RecordsSlot context={context} raw={raw} />
        </div>
      </div>
    </section>
  );
}
