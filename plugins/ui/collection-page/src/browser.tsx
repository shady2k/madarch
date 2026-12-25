import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionPageProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function fallbackHeader(raw: UiCollectionPageProps): ReactNode {
  if (!raw.title) return null;
  return (
    <header className="ui-collection-page-header flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h1 className="m-0 break-words text-h1 font-semibold text-ink">{raw.title}</h1>
        {raw.badge ? <div className="flex items-center gap-2">{raw.badge as ReactNode}</div> : null}
        {raw.actions ? <div className="flex flex-wrap items-center gap-2">{raw.actions as ReactNode}</div> : null}
      </div>
    </header>
  );
}

function CollectionHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionPageProps;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!raw.title) return null;
  if (context.hasReactComponent?.("ui.page-header") !== true) return fallbackHeader(raw);
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      title={raw.title}
      {...(raw.titleStyle ? { titleStyle: raw.titleStyle } : {})}
      {...(raw.badge !== undefined ? { badge: raw.badge } : {})}
      {...(raw.actions !== undefined ? { actions: raw.actions } : {})}
      className="!mb-0"
    />
  );
}

function RecordsSlot({ raw }: { readonly raw: UiCollectionPageProps }): ReactNode {
  const records = raw.records ?? raw.children;
  if (records !== undefined) return records as ReactNode;
  const empty = str(raw.emptyMessage);
  return empty ? <p className="m-0 text-small text-muted">{empty}</p> : null;
}

export default function CollectionPagePlugin({
  context,
  props,
}: UiReactComponentProps<UiCollectionPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCollectionPageProps;
  const className = cn("ui-collection-page flex min-w-0 flex-col gap-4", raw.className);
  const contentClass =
    raw.navigation !== undefined
      ? "grid min-w-0 grid-cols-1 items-start gap-4 min-[1180px]:grid-cols-[168px_minmax(0,1fr)]"
      : "flex min-w-0 flex-col gap-4";
  return (
    <section data-testid={str(raw.testId) ?? "collection-page"} className={className}>
      <CollectionHeader context={context} raw={raw} />
      {raw.modes !== undefined ? (
        <div data-slot="modes" className="min-w-0">
          {raw.modes as ReactNode}
        </div>
      ) : null}
      {raw.tools !== undefined ? (
        <div data-slot="tools" className="min-w-0">
          {raw.tools as ReactNode}
        </div>
      ) : null}
      <div data-slot="content" className={contentClass}>
        {raw.navigation !== undefined ? (
          <div data-slot="navigation" className="min-w-0">
            {raw.navigation as ReactNode}
          </div>
        ) : null}
        <div data-slot="records" className="min-w-0">
          <RecordsSlot raw={raw} />
        </div>
      </div>
    </section>
  );
}
