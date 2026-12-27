import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  orderByRole,
  readerRole,
  resolveRole,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
} from "@madarch/contract-ui";
import { CatalogDirectory, CatalogFilters, CatalogSearch } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import type { CatalogArea, CatalogEntry } from "./model.ts";
import { AreaMenu } from "./parts.tsx";
import { useCatalogData, useCatalogState, usePluginUpdate } from "./state.ts";
import { CatalogTypePage } from "./type-page.tsx";

import { canManagePlugins, type loadPlugins } from "./plugins.ts";

const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });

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
  areas,
}: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCatalogState>;
  readonly areas: readonly CatalogArea[];
}) {
  return (
    <AreaMenu
      context={context}
      areas={areas}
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
  readonly role?: UiRoleDefinition | undefined;
};
type CatalogGridProps = {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCatalogState>;
  readonly areas: readonly CatalogArea[];
  readonly entries: readonly CatalogEntry[];
  readonly plugins: Awaited<ReturnType<typeof loadPlugins>>;
  readonly admin: boolean;
  readonly onInspect: (entry: CatalogEntry) => void;
  readonly update: ReturnType<typeof usePluginUpdate>;
};

function CatalogGrid({
  context,
  state,
  areas,
  entries,
  plugins,
  admin,
  onInspect,
  update,
}: CatalogGridProps): ReactElement {
  const showServiceFilter = admin && [...plugins.values()].some((plugin) => plugin.catalogService);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:gap-x-5">
      <div className="contents min-[1180px]:col-span-2 min-[1180px]:col-start-1 min-[1180px]:row-start-1 min-[1180px]:flex min-[1180px]:flex-wrap min-[1180px]:items-center min-[1180px]:gap-2.5">
        <div className="col-start-1 row-start-1 min-w-0 min-[1180px]:max-w-[460px] min-[1180px]:flex-1">
          <CatalogSearch context={context} state={state} />
        </div>
        <div className="col-span-2 col-start-1 row-start-2 min-w-0 min-[1180px]:flex-1">
          <CatalogFilters context={context} state={state} showServiceFilter={showServiceFilter} />
        </div>
      </div>
      <div className="col-start-2 row-start-1 min-w-0 min-[1180px]:col-start-1 min-[1180px]:row-start-2">
        <CatalogAreas context={context} state={state} areas={areas} />
      </div>
      <div className="col-span-2 col-start-1 row-start-3 min-w-0 min-[1180px]:col-span-1 min-[1180px]:col-start-2 min-[1180px]:row-start-2">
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

function useOrderedCatalog(state: ReturnType<typeof useCatalogState>, role: UiRoleDefinition | undefined) {
  const areas = useMemo(() => orderByRole(state.allAreas, (area) => area.id, role), [state.allAreas, role]);
  const visible = useMemo(() => orderByRole(state.visible, (entry) => entry.areaId, role), [state.visible, role]);
  return { areas, visible };
}

function useRole(context: UiComponentContext): UiRoleDefinition | undefined {
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  return context.roles ? resolveRole(context.roles, roleState.role) : undefined;
}

function CatalogBody({ context, entries, plugins, role }: CatalogBodyProps): ReactElement {
  const admin = context.discoveryCurrent !== false && canManagePlugins(context);
  const serviceIds = new Set(
    [...plugins.values()].filter((plugin) => plugin.catalogService).map((plugin) => plugin.id),
  );
  const state = useCatalogState(entries, serviceIds, admin);
  const { areas, visible } = useOrderedCatalog(state, role);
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
            areas={areas}
            entries={visible}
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
  const role = useRole(context);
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
        <CatalogBody context={context} entries={data.entries} plugins={data.plugins} role={role} />
      ) : null}
    </article>
  );
}
