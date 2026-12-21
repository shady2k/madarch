import { useRef, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { AreaDisclosure, CatalogToolbar, SectionEntries } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";
import { AreaMenu, CatalogDetailSheet } from "./parts.tsx";
import { useCatalogData, useCatalogState, type CatalogState } from "./state.ts";

function CatalogRows({
  context,
  state,
  onInspect,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly onInspect: (entry: CatalogEntry, trigger: HTMLElement | null) => void;
}): ReactElement {
  if (!state.visible.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("empty")}</p>;
  if (state.areaId) {
    return <SectionEntries context={context} items={state.visible} onInspect={onInspect} />;
  }
  return (
    <>
      {state.allAreas.map((area) => (
        <AreaDisclosure
          key={area.id}
          context={context}
          area={area}
          open={Boolean(state.query.trim()) || state.expanded.has(area.id)}
          onToggle={() => {
            state.toggleArea(area.id);
          }}
          onInspect={onInspect}
        />
      ))}
    </>
  );
}

function useInspectFocus(setDetailOp: (op: string) => void) {
  const ref = useRef<HTMLElement | null>(null);
  const inspect = (entry: CatalogEntry, trigger: HTMLElement | null) => {
    ref.current = trigger;
    setDetailOp(entry.listOp);
  };
  const restore = (event: Event) => {
    const target = ref.current;
    ref.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  return { inspect, restore };
}

type CatalogBodyProps = { readonly context: UiComponentContext; readonly entries: readonly CatalogEntry[] };
function CatalogBody({ context, entries }: CatalogBodyProps): ReactElement {
  const state = useCatalogState(entries);
  const { inspect, restore } = useInspectFocus(state.setDetailOp);
  const close = () => {
    state.setDetailOp("");
  };
  return (
    <div className="cat-root min-w-0 text-[var(--fs-body)] text-ink">
      <CatalogToolbar context={context} state={state} />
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
          <CatalogRows context={context} state={state} onInspect={inspect} />
        </div>
      </div>
      <CatalogDetailSheet context={context} entry={state.detailEntry} onCloseAutoFocus={restore} onClose={close} />
    </div>
  );
}

export default function CatalogView({ context }: UiReactComponentProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const entries = useCatalogData(context);
  const actions = (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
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
