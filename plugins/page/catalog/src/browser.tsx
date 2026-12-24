import type { ReactElement } from "react";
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
import { AreaMenu } from "./parts.tsx";
import { useCatalogData, useCatalogState, usePluginUpdate } from "./state.ts";
import { CatalogTypePage } from "./type-page.tsx";

import { canManagePlugins, type loadPlugins } from "./plugins.ts";

function CatalogHeader({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const actions = (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
  );
  return (
    <div className="mb-4 border-b border-line pb-3">
      <PageHeader title={t("title")} titleStyle="sans" actions={actions} className="!mb-0" />
    </div>
  );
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
type CatalogGridProps = {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCatalogState>;
  readonly entries: readonly CatalogEntry[];
  readonly plugins: Awaited<ReturnType<typeof loadPlugins>>;
  readonly admin: boolean;
  readonly onInspect: (entry: CatalogEntry) => void;
  readonly update: ReturnType<typeof usePluginUpdate>;
};

function CatalogGrid({ context, state, entries, plugins, admin, onInspect, update }: CatalogGridProps): ReactElement {
  const showServiceFilter = admin && [...plugins.values()].some((plugin) => plugin.catalogService);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:gap-x-5">
      <div className="col-start-1 row-start-1 min-w-0 min-[1180px]:col-span-2">
        <CatalogToolbar context={context} state={state} showServiceFilter={showServiceFilter} />
      </div>
      <div className="col-start-2 row-start-1 min-w-0 min-[1180px]:col-start-1 min-[1180px]:row-start-2">
        <CatalogAreas context={context} state={state} />
      </div>
      <div className="col-span-2 col-start-1 row-start-2 min-w-0 min-[1180px]:col-span-1 min-[1180px]:col-start-2">
        <CatalogDirectory
          context={context}
          entries={entries}
          plugins={plugins}
          admin={admin}
          onInspect={onInspect}
          update={update}
        />
      </div>
    </div>
  );
}

function CatalogBody({ context, entries, plugins }: CatalogBodyProps): ReactElement {
  const admin = context.discoveryCurrent !== false && canManagePlugins(context);
  const serviceIds = new Set(
    [...plugins.values()].filter((plugin) => plugin.catalogService).map((plugin) => plugin.id),
  );
  const state = useCatalogState(entries, serviceIds, admin);
  const update = usePluginUpdate(context);
  const Alert = context.component<UiAlertProps>("ui.alert");
  const onInspect = (entry: CatalogEntry) => {
    state.setDetailOp(entry.listOp);
  };
  return (
    <div className="cat-root min-w-0 text-body text-ink">
      {update.failed ? (
        <Alert variant="problem" className="mb-3">
          {t("update-failed")}
        </Alert>
      ) : null}
      {state.detailEntry ? (
        <CatalogTypePage context={context} entry={state.detailEntry} />
      ) : (
        <>
          <CatalogHeader context={context} />
          <CatalogGrid
            context={context}
            state={state}
            entries={state.visible}
            plugins={plugins}
            admin={admin}
            onInspect={onInspect}
            update={update}
          />
        </>
      )}
    </div>
  );
}

export default function CatalogView({
  context,
  props,
}: UiReactComponentProps<{ readonly catalog?: CatalogBindings }>): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  const data = useCatalogData(context, props?.catalog);
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <article className="cat-page min-w-0 [font-family:var(--font-sans)]">
      {!data ? (
        <>
          <CatalogHeader context={context} />
          <Skeleton label={t("title")} />
        </>
      ) : null}
      {data && !data.entries ? (
        <>
          <CatalogHeader context={context} />
          <Alert variant="problem">{t("load-failed")}</Alert>
        </>
      ) : null}
      {data?.entries && data.plugins ? (
        <CatalogBody context={context} entries={data.entries} plugins={data.plugins} />
      ) : null}
    </article>
  );
}
