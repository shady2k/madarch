import { useRef, type ReactElement } from "react";
import {
  hashHref,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { CatalogDirectory, CatalogToolbar } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import type { CatalogEntry } from "./model.ts";
import { AreaMenu, CatalogDetailSheet } from "./parts.tsx";
import { useCatalogData, useCatalogState, usePluginUpdate } from "./state.ts";

import { canManagePlugins, type loadPlugins } from "./plugins.ts";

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

function CatalogAreas({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCatalogState>;
}) {
  return (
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
  );
}

type CatalogBodyProps = {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
  readonly plugins: Awaited<ReturnType<typeof loadPlugins>>;
};
function CatalogBody({ context, entries, plugins }: CatalogBodyProps): ReactElement {
  const admin = context.discoveryCurrent !== false && canManagePlugins(context);
  const serviceIds = new Set(
    [...plugins.values()].filter((plugin) => plugin.catalogService).map((plugin) => plugin.id),
  );
  const state = useCatalogState(entries, serviceIds, admin);
  const update = usePluginUpdate(context);
  const Alert = context.component<UiAlertProps>("ui.alert");
  const { inspect, restore } = useInspectFocus(state.setDetailOp);
  const close = () => {
    state.setDetailOp("");
  };
  return (
    <div className="cat-root min-w-0 text-body text-ink">
      <CatalogToolbar context={context} state={state} showServiceFilter={admin && serviceIds.size > 0} />
      {update.failed ? <Alert variant="problem">{t("update-failed")}</Alert> : null}
      <div className="grid min-w-0 gap-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:items-start min-[1180px]:gap-5">
        <CatalogAreas context={context} state={state} />
        <CatalogDirectory
          context={context}
          entries={state.visible}
          plugins={plugins}
          admin={admin}
          onInspect={inspect}
          update={update}
        />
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
  const data = useCatalogData(context, props?.catalog);
  const Alert = context.component<UiAlertProps>("ui.alert");
  const actions = (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
  );
  return (
    <article className="cat-page min-w-0 [font-family:var(--font-sans)]">
      <div className="mb-4 border-b border-line pb-3">
        <PageHeader title={t("title")} titleStyle="sans" actions={actions} className="!mb-0" />
      </div>
      {data === undefined ? <Skeleton label={t("title")} /> : null}
      {data && !data.entries ? <Alert variant="problem">{t("load-failed")}</Alert> : null}
      {data?.entries && data.plugins ? (
        <CatalogBody context={context} entries={data.entries} plugins={data.plugins} />
      ) : null}
    </article>
  );
}
