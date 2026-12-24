import { useId, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogSource } from "./model.ts";

export function CatalogsAside({
  context,
  sources,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly CatalogSource[];
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const addReasonId = useId();
  return (
    <aside className="pref-side mt-7 min-w-0 [overflow-wrap:anywhere]">
      <PageHeader variant="section" title={t("catalogs")} />
      <div className="border-b border-line py-3.5 max-[900px]:py-2">
        <div className="text-body font-medium text-ink">{t("builtin-catalog")}</div>
        <p className="mb-0 mt-1 text-small text-secondary">{t("builtin-catalog-desc")}</p>
      </div>
      {sources.map((source) => (
        <div key={source.id} className="border-b border-line py-3.5 max-[900px]:py-2">
          <div className="text-body font-medium text-ink">{source.label}</div>
          <p className="mb-0 mt-1 text-small text-secondary [font-family:var(--font-mono)]">{source.url}</p>
        </div>
      ))}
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
