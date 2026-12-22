import { useRef, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { CatalogToolbar, SectionEntries } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import type { CatalogEntry } from "./model.ts";
import { AreaMenu, CatalogDetailSheet } from "./parts.tsx";
import { useCatalogData, useCatalogState } from "./state.ts";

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
      <div className="grid min-w-0 gap-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:items-start min-[1180px]:gap-5">
        <AreaMenu
          context={context}
          areas={state.allAreas}
          allCount={state.queryMatches.length}
          selectedArea={state.areaId}
          selectedLabel={state.areaTitle}
          open={state.menuOpen}
          onToggle={() => {
            state.setMenuOpen((open) => !open);
          }}
          onSelect={state.pickArea}
        />
        <div className="min-w-0">
          {state.visible.length ? (
            <SectionEntries context={context} items={state.visible} onInspect={inspect} />
          ) : (
            <p role="status" className="m-0 text-small text-muted">
              {t("empty")}
            </p>
          )}
        </div>
      </div>
      <CatalogDetailSheet context={context} entry={state.detailEntry} onCloseAutoFocus={restore} onClose={close} />
    </div>
  );
}

export default function CatalogView({
  context,
  props,
}: UiReactComponentProps<{ readonly catalog?: CatalogBindings }>): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const entries = useCatalogData(context, props?.catalog);
  const actions = (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
  );
  return (
    <article className="cat-page min-w-0 [font-family:var(--font-sans)]">
      <div className="mb-4 border-b border-line pb-3">
        <PageHeader
          title={t("title")}
          actions={actions}
          className="!mb-0 [&_h1]:![font-family:var(--font-sans)] [&_h1]:!text-[24px] [&_h1]:!leading-[1.25]"
        />
      </div>
      {entries === undefined ? <Skeleton label={t("title")} /> : null}
      {entries && !entries.length ? <p role="status">{t("unavailable")}</p> : null}
      {entries?.length ? <CatalogBody context={context} entries={entries} /> : null}
    </article>
  );
}
