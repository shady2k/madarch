import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  orderByRole,
  readerRole,
  resolveRole,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionPageProps,
  type UiComponentContext,
  type UiComponentType,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
  type UiTypeCatalogProps,
} from "@madarch/contract-ui";
import { CatalogDirectory, CatalogToolbar } from "./list-parts.tsx";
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

function CatalogToolbarSlot(props: CatalogGridProps): ReactElement {
  const showServiceFilter = props.admin && [...props.plugins.values()].some((plugin) => plugin.catalogService);
  return <CatalogToolbar context={props.context} state={props.state} showServiceFilter={showServiceFilter} />;
}

function CatalogDirectorySlot(props: CatalogGridProps): ReactElement {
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

function CatalogGrid(props: CatalogGridProps): ReactElement {
  const { context, state, areas } = props;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:gap-x-5">
      <div className="col-start-1 row-start-1 min-w-0 min-[1180px]:col-span-2">
        <CatalogToolbarSlot {...props} />
      </div>
      <div className="col-start-2 row-start-1 min-w-0 min-[1180px]:col-start-1 min-[1180px]:row-start-2">
        <CatalogAreas context={context} state={state} areas={areas} />
      </div>
      <div className="col-span-2 col-start-1 row-start-2 min-w-0 min-[1180px]:col-span-1 min-[1180px]:col-start-2">
        <CatalogDirectorySlot {...props} />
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

function ServiceCatalog({
  TypeCatalog,
  ...props
}: CatalogGridProps & { readonly TypeCatalog: UiComponentType<UiTypeCatalogProps> }): ReactElement {
  return (
    <TypeCatalog
      title={t("title")}
      titleStyle="sans"
      settingsHref={hashHref("settings")}
      settingsLabel={t("settings")}
      toolbar={<CatalogToolbarSlot {...props} />}
      navigation={<CatalogAreas context={props.context} state={props.state} areas={props.areas} />}
      records={<CatalogDirectorySlot {...props} />}
    />
  );
}

function CollectionCatalog({
  CollectionPage,
  TypeCatalog,
  ...props
}: CatalogGridProps & {
  readonly CollectionPage: UiComponentType<UiCollectionPageProps>;
  readonly TypeCatalog: UiComponentType<UiTypeCatalogProps> | undefined;
}): ReactElement {
  const directory = <CatalogDirectorySlot {...props} />;
  const records = TypeCatalog ? <TypeCatalog records={directory} /> : directory;
  return (
    <CollectionPage
      title={t("title")}
      titleStyle="sans"
      actions={<CatalogSettingsAction context={props.context} />}
      tools={<CatalogToolbarSlot {...props} />}
      navigation={<CatalogAreas context={props.context} state={props.state} areas={props.areas} />}
      records={records}
    />
  );
}

function CatalogWorkspace(props: CatalogGridProps): ReactElement {
  const { context } = props;
  const CollectionPage =
    context.hasReactComponent?.("ui.collection-page") === true
      ? context.component<UiCollectionPageProps>("ui.collection-page")
      : undefined;
  const TypeCatalog =
    context.hasReactComponent?.("ui.type-catalog") === true
      ? context.component<UiTypeCatalogProps>("ui.type-catalog")
      : undefined;
  if (CollectionPage) {
    return <CollectionCatalog {...props} CollectionPage={CollectionPage} TypeCatalog={TypeCatalog} />;
  }
  if (TypeCatalog) return <ServiceCatalog {...props} TypeCatalog={TypeCatalog} />;
  return (
    <>
      <CatalogHeader context={context} />
      <CatalogGrid {...props} />
    </>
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
        <CatalogTypePage context={context} entry={state.detailEntry} />
      ) : (
        <CatalogWorkspace
          context={context}
          state={state}
          areas={areas}
          entries={visible}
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
