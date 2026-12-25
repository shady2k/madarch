import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTypeCatalogProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function catalogAction({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeCatalogProps;
}): ReactNode {
  if (raw.actions !== undefined) return raw.actions as ReactNode;
  const href = str(raw.settingsHref);
  const label = str(raw.settingsLabel);
  if (!href || !label || context.hasReactComponent?.("ui.button") !== true) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {label}
    </Button>
  );
}

function CatalogHeaderFallback({
  raw,
  actions,
}: {
  readonly raw: UiTypeCatalogProps;
  readonly actions: ReactNode;
}): ReactElement {
  return (
    <header className="ui-type-catalog-header flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {raw.title ? <h1 className="m-0 break-words text-h1 font-semibold text-ink">{raw.title}</h1> : null}
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}

function hasCatalogHeader(raw: UiTypeCatalogProps): boolean {
  return Boolean(raw.title) || raw.settingsHref !== undefined;
}

function CatalogHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeCatalogProps;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!hasCatalogHeader(raw)) return null;
  const actions = catalogAction({ context, raw });
  if (context.hasReactComponent?.("ui.page-header") !== true) {
    return <CatalogHeaderFallback raw={raw} actions={actions} />;
  }
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      title={raw.title ?? ""}
      {...(raw.titleStyle ? { titleStyle: raw.titleStyle } : {})}
      {...(actions ? { actions } : {})}
      className="!mb-0"
    />
  );
}

function CatalogHeaderBlock({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeCatalogProps;
}): ReactElement | null {
  if (raw.header === undefined && !hasCatalogHeader(raw)) return null;
  return (
    <div className="mb-4 min-w-0 border-b border-line pb-3">
      <CatalogHeader context={context} raw={raw} />
    </div>
  );
}

function RecordsSlot({ raw }: { readonly raw: UiTypeCatalogProps }): ReactNode {
  const records = raw.records ?? raw.children;
  if (records !== undefined) return records as ReactNode;
  const empty = str(raw.emptyMessage);
  return empty ? <p className="m-0 text-small text-muted">{empty}</p> : null;
}

export default function TypeCatalogPlugin({ context, props }: UiReactComponentProps<UiTypeCatalogProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTypeCatalogProps;
  const contentClass =
    raw.navigation !== undefined
      ? "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:gap-x-5"
      : "flex min-w-0 flex-col gap-3";
  return (
    <section
      data-testid={str(raw.testId) ?? "type-catalog"}
      className={cn("ui-type-catalog min-w-0 text-body text-ink", raw.className)}
    >
      <CatalogHeaderBlock context={context} raw={raw} />
      {raw.toolbar !== undefined ? (
        <div data-slot="toolbar" className="mb-3 min-w-0">
          {raw.toolbar as ReactNode}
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
