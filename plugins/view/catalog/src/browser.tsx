import type { ReactElement } from "react";
import {
  hashHref,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { AreaDisclosure, CatalogToolbar, SectionEntries } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";
import { AreaMenu, CatalogDetail } from "./parts.tsx";
import { useCatalogData, useCatalogState, type CatalogState } from "./state.ts";

const SETTINGS_LINK =
  "inline-flex h-[var(--control-compact)] shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-strong)] px-2.5 text-[var(--fs-small)] font-medium text-ink no-underline hover:bg-[var(--surface-hover)]";
const WIDE_GRID = "grid grid-cols-1 items-start gap-6 min-[901px]:grid-cols-[minmax(0,1.55fr)_minmax(340px,1fr)]";
const SINGLE_GRID = "grid grid-cols-1 items-start gap-6";

function CatalogRows({
  context,
  state,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly onSelect: (entry: CatalogEntry) => void;
}): ReactElement {
  if (!state.visible.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("empty")}</p>;
  if (state.areaId) {
    return <SectionEntries context={context} items={state.visible} selectedOp={state.selectedOp} onSelect={onSelect} />;
  }
  return (
    <>
      {state.allAreas.map((area) => (
        <AreaDisclosure
          key={area.id}
          context={context}
          area={area}
          open={Boolean(state.query.trim()) || state.expanded.has(area.id)}
          selectedOp={state.selectedOp}
          onToggle={() => {
            state.toggleArea(area.id);
          }}
          onSelect={onSelect}
        />
      ))}
    </>
  );
}

function CatalogDetailPane({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement | null {
  if (!state.selected) return null;
  const cls = state.detailOpen ? "block min-w-0" : "hidden min-w-0 min-[901px]:block";
  return (
    <div className={cls}>
      <CatalogDetail
        context={context}
        entry={state.selected}
        onBack={() => {
          state.setDetailOpen(false);
        }}
      />
    </div>
  );
}

function CatalogBody({
  context,
  entries,
}: {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
}): ReactElement {
  const state = useCatalogState(entries);
  const select = (entry: CatalogEntry) => {
    state.setSelectedOp(entry.listOp);
    state.setDetailOpen(true);
  };
  const listCls = state.detailOpen ? "min-w-0 max-[900px]:hidden" : "min-w-0";
  return (
    <div className="cat-root min-w-0 text-[var(--fs-body)] text-ink">
      <CatalogToolbar context={context} state={state} total={entries.length} />
      <div className={state.selected ? WIDE_GRID : SINGLE_GRID}>
        <div className={listCls}>
          <div className="grid grid-cols-1 items-start gap-[22px] min-[1180px]:grid-cols-[175px_minmax(0,1fr)]">
            <AreaMenu
              context={context}
              areas={state.allAreas}
              allCount={state.queryMatches.length}
              selectedArea={state.areaId}
              open={state.menuOpen}
              onSelect={state.pickArea}
            />
            <div className="min-w-0">
              <CatalogRows context={context} state={state} onSelect={select} />
            </div>
          </div>
        </div>
        <CatalogDetailPane context={context} state={state} />
      </div>
    </div>
  );
}

export default function CatalogView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const entries = useCatalogData(context);
  const actions = (
    <a href={hashHref("settings")} className={SETTINGS_LINK}>
      {t("settings")}
    </a>
  );
  return (
    <article className="cat-page min-w-0">
      <div className="mb-4 border-b border-line pb-4">
        <PageHeader title={t("title")} actions={actions} className="mb-0" />
      </div>
      {entries === undefined ? <Skeleton label={t("title")} /> : null}
      {entries && !entries.length ? <p role="status">{t("unavailable")}</p> : null}
      {entries?.length ? <CatalogBody context={context} entries={entries} /> : null}
    </article>
  );
}
