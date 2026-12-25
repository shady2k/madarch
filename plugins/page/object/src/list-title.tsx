import { messages } from "@madarch/contract-i18n";
import { useState, type ReactNode, type ReactElement } from "react";
import {
  catalogTypeLocation,
  resolveObjectBinding,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiIconProps,
  type UiObjectBinding,
  type UiObjectModel,
  type UiPageHeaderProps,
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

interface ListWorkspaceProps extends ListTitleProps {
  readonly total?: number | undefined;
  readonly viewTitle?: string | undefined;
  readonly renderBody?: (createAction?: ReactNode, onAbout?: () => void) => ReactNode;
  readonly onCreated?: () => void;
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
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const Breadcrumb = context.component("ui.breadcrumb");
  const crumbs = [
    { label: t("home"), href: "#" },
    { label: area, ...(catalog ? { href: catalog.areaHref } : {}) },
  ];
  return (
    <Header
      title={model.title}
      className="mb-0"
      breadcrumbs={<Breadcrumb items={crumbs} />}
      {...(total === undefined ? {} : { badge: <Badge variant="neutral">{String(total)}</Badge> })}
      actions={
        <Tabs
          label={model.title}
          activeId="records"
          items={[
            { id: "records", label: t("records") },
            ...(catalog ? [{ id: "type", label: t("about-type"), href: catalog.typeHref }] : []),
          ]}
        />
      }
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

  return (
    <>
      <ListHeader context={context} model={model} total={p.total} catalog={catalog} area={area} />
      {p.renderBody?.(createAction, about.open)}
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
