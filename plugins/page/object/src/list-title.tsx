import { messages } from "@madarch/contract-i18n";
import { useState, type ReactNode, type ReactElement } from "react";
import {
  catalogTypeLocation,
  resolveObjectBinding,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiEntityWorkspaceProps,
  type UiIconProps,
  type UiObjectBinding,
  type UiObjectModel,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { ObjectEditPanel, type ObjectEditActions } from "./edit-actions.tsx";
import { CreateRecordForm } from "./list-create.tsx";
import { t } from "./messages.ts";

export interface ListTitleProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions | undefined;
}

type CatalogLocation = ReturnType<typeof catalogTypeLocation>;

function areaLabel(catalog: CatalogLocation, fallback: string): string {
  if (!catalog?.areaId) return fallback;
  const key = `catalog-area-${catalog.areaId}`;
  const presentation = catalog.presentation;
  const label = presentation && messages(presentation.namespace, presentation.locales)(key);
  return label && label !== key ? label : catalog.areaId;
}

function createBinding(context: UiComponentContext, kind: string | undefined) {
  const binding = kind && resolveObjectBinding(context.operations, kind);
  if (!binding) return undefined;
  const operation = binding.detail.operation.replace(/\.get$/, ".create");
  if (operation === binding.detail.operation) return undefined;
  return context.operations.some((op) => op.name === operation && op.owner === binding.owner)
    ? { binding, operation }
    : undefined;
}

function sourceDetails({ context, binding, actions }: ListTitleProps) {
  const source = context.operations.find((op) => op.name === actions?.loaded.sourceOperation && op.collection);
  const catalog = source ? catalogTypeLocation(context.pages, source.name) : undefined;
  return {
    catalog,
    area: areaLabel(catalog, source?.collection?.space ?? binding.collection.label),
    create: createBinding(context, source?.entityKind),
  };
}

function ListSettingsDialog({
  context,
  actions,
  title,
  close,
}: Pick<ListTitleProps, "context" | "actions"> & {
  readonly title: string;
  readonly close: () => void;
}) {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open
      title={`${t("about-view")} · ${title}`}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {actions?.editing ? <ObjectEditPanel context={context} actions={actions} /> : null}
    </Dialog>
  );
}

function CreateDialog({
  context,
  create,
  close,
  onChanged,
}: {
  readonly context: UiComponentContext;
  readonly create: NonNullable<ReturnType<typeof createBinding>>;
  readonly close: () => void;
  readonly onChanged: (() => void) | undefined;
}) {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open
      title={t("create")}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <CreateRecordForm
        context={context}
        {...create}
        onCancel={close}
        onSaved={() => {
          close();
          onChanged?.();
        }}
      />
    </Dialog>
  );
}

function listCrumbs(catalog: CatalogLocation, area: string) {
  return [
    { label: t("home"), href: "#" },
    { label: area, ...(catalog ? { href: catalog.areaHref } : {}) },
  ];
}

function listTabItems(catalog: CatalogLocation) {
  return [
    { id: "records", label: t("records") },
    ...(catalog ? [{ id: "type", label: t("about-type"), href: catalog.typeHref }] : []),
  ];
}

interface ListWorkspaceProps extends ListTitleProps {
  readonly total?: number | undefined;
  readonly viewTitle?: string | undefined;
  readonly renderBody?: (createAction?: ReactNode, onAbout?: () => void) => ReactNode;
  readonly onCreated?: () => void;
}

function listBadge(context: UiComponentContext, total: number | undefined): ReactElement | undefined {
  if (total === undefined) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="neutral">{String(total)}</Badge>;
}

function listTabs(context: UiComponentContext, model: UiObjectModel, catalog: CatalogLocation): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return <Tabs label={model.title} activeId="records" items={listTabItems(catalog)} />;
}

function ListHeader({
  context,
  model,
  total,
  catalog,
  area,
}: Pick<ListWorkspaceProps, "context" | "model" | "total"> & {
  readonly catalog: CatalogLocation;
  readonly area: string;
}) {
  const crumbs = listCrumbs(catalog, area);
  const badge = listBadge(context, total);
  const actions = listTabs(context, model, catalog);
  if (context.hasReactComponent?.("ui.record-header") === true) {
    const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
    return (
      <RecordHeader
        title={model.title}
        className="mb-0"
        trail={crumbs}
        {...(badge ? { badge } : {})}
        actions={actions}
      />
    );
  }
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  return (
    <Header
      title={model.title}
      className="mb-0"
      breadcrumbs={<Breadcrumb items={crumbs} />}
      {...(badge ? { badge } : {})}
      actions={actions}
    />
  );
}

function CreateAction({ context, open }: { readonly context: UiComponentContext; readonly open: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button type="button" size="sm" onClick={open}>
      <Icon name="plus" size={14} />
      {t("create")}
    </Button>
  );
}

function useListAbout(actions: ObjectEditActions | undefined) {
  const [showAbout, setShowAbout] = useState(false);
  const open = () => {
    setShowAbout(true);
    if (actions?.canEdit && !actions.editing) actions.onToggleEdit();
  };
  const close = () => {
    setShowAbout(false);
    actions?.onCloseEdit();
  };
  return { showAbout, open, close };
}

function WorkspaceView({
  context,
  model,
  total,
  catalog,
  area,
  body,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly total: number | undefined;
  readonly catalog: CatalogLocation;
  readonly area: string;
  readonly body: ReactNode;
}): ReactElement {
  if (context.hasReactComponent?.("ui.entity-workspace") === true) {
    const EntityWorkspace = context.component<UiEntityWorkspaceProps>("ui.entity-workspace");
    return (
      <EntityWorkspace
        title={model.title}
        trail={listCrumbs(catalog, area)}
        badge={listBadge(context, total)}
        tabs={listTabItems(catalog)}
        activeTab="records"
        tabsLabel={model.title}
        records={body}
      />
    );
  }
  return (
    <>
      <ListHeader context={context} model={model} total={total} catalog={catalog} area={area} />
      {body}
    </>
  );
}

export function ListTitleRegion(p: ListWorkspaceProps): ReactElement {
  const { context, model, actions } = p;
  const [creating, setCreating] = useState(false);
  const { create, catalog, area } = sourceDetails(p);
  const about = useListAbout(actions);
  const openCreate = () => {
    setCreating(true);
  };
  const closeCreate = () => {
    setCreating(false);
  };
  const createAction = create ? <CreateAction context={context} open={openCreate} /> : undefined;
  const body = p.renderBody?.(createAction, about.open);
  return (
    <>
      <WorkspaceView context={context} model={model} total={p.total} catalog={catalog} area={area} body={body} />
      {about.showAbout ? (
        <ListSettingsDialog
          context={context}
          title={p.viewTitle ?? model.title}
          close={about.close}
          actions={actions}
        />
      ) : null}
      {create && creating ? (
        <CreateDialog context={context} create={create} close={closeCreate} onChanged={p.onCreated} />
      ) : null}
    </>
  );
}
