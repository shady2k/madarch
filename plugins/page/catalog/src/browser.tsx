import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  orderByRole,
  readerRole,
  resolveRole,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionPageProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type UiReactComponentProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
  type UiTypeCatalogProps,
} from "@madarch/contract-ui";
import { CatalogDirectory, CatalogServiceFilter, CatalogToolbar, CatalogViewModeTabs } from "./list-parts.tsx";
import { CatalogDependencySection } from "./dependency-section.tsx";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import type { CatalogArea, CatalogEntry } from "./model.ts";
import { AreaMenu } from "./parts.tsx";
import { useCatalogData, useCatalogState, usePluginUpdate } from "./state.ts";
import { CatalogTypePage } from "./type-page.tsx";

import { canManagePlugins, type loadPlugins } from "./plugins.ts";

const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });

function CatalogSettingsAction({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
  );
}

function CatalogHeader({ context }: { readonly context: UiComponentContext }): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const actions = <CatalogSettingsAction context={context} />;
  return (
    <div className="mb-4 border-b border-line pb-3">
      <PageHeader
        title={t("title")}
        description={t("description")}
        titleStyle="sans"
        inlineActions
        actions={actions}
        className="!mb-0"
      />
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
type CatalogWorkspaceProps = {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCatalogState>;
  readonly areas: readonly CatalogArea[];
  readonly entries: readonly CatalogEntry[];
  readonly allEntries: readonly CatalogEntry[];
  readonly plugins: Awaited<ReturnType<typeof loadPlugins>>;
  readonly admin: boolean;
  readonly onInspect: (entry: CatalogEntry) => void;
  readonly update: ReturnType<typeof usePluginUpdate>;
};

function CatalogToolbarSlot(props: CatalogWorkspaceProps): ReactElement {
  return <CatalogToolbar context={props.context} state={props.state} />;
}

function CatalogNavigationSlot(props: CatalogWorkspaceProps): ReactElement {
  const showServiceFilter =
    props.state.viewMode !== "schema" &&
    props.admin &&
    [...props.plugins.values()].some((plugin) => plugin.catalogService);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 min-[1180px]:grid-cols-1 min-[1180px]:items-stretch min-[1180px]:gap-2.5">
      <div className="contents min-[1180px]:order-2 min-[1180px]:block">
        <CatalogAreas context={props.context} state={props.state} areas={props.areas} />
      </div>
      {showServiceFilter ? (
        <div className="col-start-2 row-start-1 shrink-0 min-[1180px]:order-1 min-[1180px]:col-start-1 min-[1180px]:row-start-1">
          <CatalogServiceFilter context={props.context} state={props.state} />
        </div>
      ) : null}
    </div>
  );
}

function CatalogDirectorySlot(props: CatalogWorkspaceProps): ReactElement {
  if (props.state.viewMode === "schema") {
    return (
      <CatalogDependencySection
        context={props.context}
        entries={props.entries}
        allEntries={props.allEntries}
        scopeLabel={props.state.areaTitle}
        scopeKey={props.state.areaId}
        onInspect={props.onInspect}
      />
    );
  }
  return (
    <CatalogDirectory
      context={props.context}
      entries={props.entries}
      plugins={props.plugins}
      admin={props.admin}
      onInspect={props.onInspect}
      update={props.update}
    />
  );
}

function useOrderedCatalog(state: ReturnType<typeof useCatalogState>, role: UiRoleDefinition | undefined) {
  const areas = useMemo(() => orderByRole(state.allAreas, (area) => area.id, role), [state.allAreas, role]);
  const visible = useMemo(
    () => (state.query.trim() ? state.visible : orderByRole(state.visible, (entry) => entry.areaId, role)),
    [state.query, state.visible, role],
  );
  return { areas, visible };
}

function useRole(context: UiComponentContext): UiRoleDefinition | undefined {
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  return context.roles ? resolveRole(context.roles, roleState.role) : undefined;
}

function useWideHeader(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? true
      : window.matchMedia("(min-width: 640px)").matches,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(min-width: 640px)");
    const onChange = () => {
      setWide(mql.matches);
    };
    setWide(mql.matches);
    mql.addEventListener("change", onChange);
    return () => {
      mql.removeEventListener("change", onChange);
    };
  }, []);
  return wide;
}

function CatalogWorkspace(props: CatalogWorkspaceProps): ReactElement {
  const { context, state } = props;
  const wideHeader = useWideHeader();
  const isSchema = state.viewMode === "schema";
  const CollectionPage = context.component<UiCollectionPageProps>("ui.collection-page");
  const TypeCatalog = context.component<UiTypeCatalogProps>("ui.type-catalog");
  const actions = wideHeader ? (
    <div className="flex shrink-0 items-center gap-2">
      <CatalogViewModeTabs context={context} state={state} />
      <CatalogSettingsAction context={context} />
    </div>
  ) : (
    <CatalogSettingsAction context={context} />
  );
  return (
    <CollectionPage
      title={t("title")}
      {...(isSchema ? {} : { description: t("description") })}
      titleStyle="sans"
      inlineActions
      actions={actions}
      {...(wideHeader ? {} : { modes: <CatalogViewModeTabs context={context} state={state} fullWidth /> })}
      {...(isSchema ? {} : { tools: <CatalogToolbarSlot {...props} /> })}
      navigation={<CatalogNavigationSlot {...props} />}
      records={<TypeCatalog records={<CatalogDirectorySlot {...props} />} />}
    />
  );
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
        <CatalogTypePage context={context} entry={state.detailEntry} allEntries={entries} />
      ) : (
        <CatalogWorkspace
          context={context}
          state={state}
          areas={areas}
          entries={visible}
          allEntries={entries}
          plugins={plugins}
          admin={admin}
          onInspect={onInspect}
          update={update}
        />
      )}
    </div>
  );
}

export default function CatalogView({
  context,
  props,
}: UiReactComponentProps<{ readonly catalog?: CatalogBindings }>): ReactElement {
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const data = useCatalogData(context, props?.catalog);
  const role = useRole(context);
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <article className="cat-page min-w-0 [font-family:var(--font-sans)]">
      {!data ? (
        <>
          <CatalogHeader context={context} />
          <PageLoading label={t("title")} variant="strip" />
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
