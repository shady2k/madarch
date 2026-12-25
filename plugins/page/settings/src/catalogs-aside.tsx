import { useId, type ReactElement } from "react";
import {
  staticCollection,
  text,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogSource } from "./model.ts";

function CatalogsError({
  context,
  onRetry,
}: {
  readonly context: UiComponentContext;
  readonly onRetry?: () => void;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="mb-3 flex flex-col items-start gap-2">
      <Alert variant="problem">{t("catalogs-load-failed")}</Alert>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("retry")}
        </Button>
      ) : null}
    </div>
  );
}

export function CatalogsAside({
  context,
  sources,
  failed,
  onRetry,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly CatalogSource[];
  readonly failed?: boolean;
  readonly onRetry?: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const addReasonId = useId();
  const rows = [
    { id: "builtin", label: t("builtin-catalog"), url: t("builtin-catalog-desc") },
    ...sources.map(({ id, label, url }) => ({ id: `catalog:${id}`, label, url })),
  ];
  return (
    <aside className="pref-side mt-7 min-w-0 [overflow-wrap:anywhere]">
      <PageHeader variant="section" title={t("catalogs")} />
      {failed ? <CatalogsError context={context} {...(onRetry ? { onRetry } : {})} /> : null}
      <Collection
        {...staticCollection({ entityKind: "page", id: "settings-catalogs" }, rows, [
          { key: "label", label: t("catalogs") },
        ])}
        rowControls={(row) => ({ subtitle: text(row.url) })}
      />
      <div className="mt-3 flex flex-col items-start gap-1.5 max-[900px]:mt-2">
        <Button variant="outline" size="sm" disabled aria-describedby={addReasonId}>
          {t("catalog-add")}
        </Button>
        <p id={addReasonId} className="m-0 text-small text-secondary">
          {t("catalog-add-soon")}
        </p>
      </div>
    </aside>
  );
}
