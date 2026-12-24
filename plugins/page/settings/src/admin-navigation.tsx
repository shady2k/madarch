import type { ReactElement } from "react";
import {
  isNavPageVisible,
  type UiBadgeProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function NavigationSection({ context }: { readonly context: UiComponentContext }): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const pages = (context.pages ?? []).filter((entry) => isNavPageVisible(entry.page.nav, context.operations));
  return (
    <section className="min-w-0">
      <PageHeader
        variant="section"
        title={t("section-navigation")}
        description={t("navigation-desc")}
        className="mb-3"
      />
      {!pages.length ? (
        <p className="m-0 py-3 text-small text-muted">{t("navigation-empty")}</p>
      ) : (
        <div className="flex flex-col">
          {pages.map((entry) => {
            const slot = entry.page.nav?.section === "bottom" ? t("navigation-slot-bottom") : t("navigation-slot-top");
            return (
              <div
                key={entry.pageId}
                className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-2.5 py-3"
              >
                <span className="min-w-0 truncate text-body font-medium text-ink">
                  {entry.page.title ?? entry.pageId}
                </span>
                <Badge variant="outline">{slot}</Badge>
              </div>
            );
          })}
        </div>
      )}
      <p className="mb-0 mt-3 text-small text-secondary">{t("navigation-readonly-note")}</p>
    </section>
  );
}
