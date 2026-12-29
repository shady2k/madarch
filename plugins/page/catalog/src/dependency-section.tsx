import { useMemo, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDiagramFrameProps,
  UiPageHeaderProps,
  UiTextProps,
} from "@madarch/contract-ui";
import { buildDependencyPages, type DependencyGraphPage } from "./dependency-diagram.ts";
import { t } from "./messages.ts";
import { catalogTypeHref, type CatalogEntry } from "./model.ts";

interface Props {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
  readonly allEntries: readonly CatalogEntry[];
  readonly scopeLabel: string;
  readonly scopeKey: string;
}

const summaryText = (p: DependencyGraphPage) =>
  t("dependency-summary", {
    kinds: t("dependency-kinds", { count: p.nodeCount }),
    links: t("dependency-links", { count: p.edgeCount }),
    layers: t("dependency-layers", { count: p.layers }),
  });

const pageText = (context: UiComponentContext, label: string): ReactElement => {
  if (!context.hasReactComponent?.("ui.text")) {
    return <span className="whitespace-nowrap tabular-nums text-small text-secondary">{label}</span>;
  }
  const Text = context.component<UiTextProps>("ui.text");
  return (
    <Text size="small" tone="secondary" tabular className="whitespace-nowrap">
      {label}
    </Text>
  );
};

function Pager(p: {
  readonly context: UiComponentContext;
  readonly index: number;
  readonly total: number;
  readonly go: (next: number) => void;
}): ReactElement | undefined {
  if (p.total <= 1) return undefined;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const label = t("dependency-page", { current: p.index + 1, total: p.total });
  return (
    <div className="flex shrink-0 items-center gap-2" data-testid="catalog-dependency-pager">
      <Button
        variant="outline"
        size="sm"
        disabled={p.index === 0}
        onClick={() => {
          p.go(p.index - 1);
        }}
      >
        {t("dependency-prev")}
      </Button>
      {pageText(p.context, label)}
      <Button
        variant="outline"
        size="sm"
        disabled={p.index >= p.total - 1}
        onClick={() => {
          p.go(p.index + 1);
        }}
      >
        {t("dependency-next")}
      </Button>
    </div>
  );
}

function useDependencyPages(
  entries: readonly CatalogEntry[],
  allEntries: readonly CatalogEntry[],
  pages: UiComponentContext["pages"],
): readonly DependencyGraphPage[] {
  const typeHrefs = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of allEntries) {
      const href = catalogTypeHref(pages, entry);
      if (href) map.set(entry.prefix, href);
    }
    return map;
  }, [allEntries, pages]);
  return useMemo(
    () => buildDependencyPages(entries, allEntries, (prefix) => typeHrefs.get(prefix)),
    [entries, allEntries, typeHrefs],
  );
}

export function CatalogDependencySection(p: Props): ReactElement | null {
  const { context } = p;
  const pages = useDependencyPages(p.entries, p.allEntries, context.pages);
  const [cursor, setCursor] = useState({ key: p.scopeKey, index: 0 });
  const index = cursor.key === p.scopeKey ? Math.min(cursor.index, Math.max(pages.length - 1, 0)) : 0;
  const page = pages[index];
  if (!page || context.hasReactComponent?.("ui.diagram-frame") !== true) return null;
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Frame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  const Text = context.hasReactComponent("ui.text") ? context.component<UiTextProps>("ui.text") : undefined;
  const title = `${t("dependency-diagram")} · ${p.scopeLabel}`;
  const actions = Pager({
    context,
    index,
    total: pages.length,
    go: (next) => {
      setCursor({ key: p.scopeKey, index: next });
    },
  });
  return (
    <section className="mt-5 flex min-w-0 flex-col gap-2" data-testid="catalog-dependency-diagram">
      <Header variant="section" titleStyle="sans" title={title} className="!mb-0" {...(actions ? { actions } : {})} />
      {Text ? (
        <Text size="small" tone="secondary" tabular data-testid="catalog-dependency-summary">
          {summaryText(page)}
        </Text>
      ) : (
        <p className="m-0 tabular-nums text-small text-secondary" data-testid="catalog-dependency-summary">
          {summaryText(page)}
        </p>
      )}
      <Frame title={title} format="mermaid" source={page.source} defaultZoom="fit" hideTitle />
    </section>
  );
}
