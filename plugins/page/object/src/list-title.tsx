import { messages } from "@madarch/contract-i18n";
import { useState, type ReactElement } from "react";
import {
  catalogTypeLocation,
  resolveObjectBinding,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiObjectBinding,
  type UiObjectModel,
  type UiPageHeaderProps,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { ObjectEditPanel, type ObjectEditActions } from "./edit-actions.tsx";
import { CreateRecordForm } from "./list-create.tsx";
import { t } from "./messages.ts";

interface ListTitleProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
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

function ListActions({
  context,
  catalog,
  actions,
  onCreate,
}: {
  readonly context: UiComponentContext;
  readonly catalog: CatalogLocation;
  readonly actions: ObjectEditActions | undefined;
  readonly onCreate: (() => void) | undefined;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <>
      {onCreate ? (
        <Button type="button" onClick={onCreate}>
          {t("create")}
        </Button>
      ) : null}
      {catalog ? (
        <Button href={catalog.typeHref} variant="ghost">
          <Icon name="info" size={16} />
          {t("about-type")}
        </Button>
      ) : null}
      {actions?.canEdit ? (
        <Button type="button" variant="outline" onClick={actions.onToggleEdit}>
          {t("query-settings")}
        </Button>
      ) : null}
    </>
  );
}

function ListSettingsSheet({ context, actions }: Pick<ListTitleProps, "context" | "actions">) {
  if (!actions?.editing) return null;
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={t("query-settings")}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) actions.onCloseEdit();
      }}
    >
      <ObjectEditPanel context={context} actions={actions} />
    </Sheet>
  );
}

function CreateSheet({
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
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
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
    </Sheet>
  );
}

export function ListTitleRegion(p: ListTitleProps): ReactElement {
  const { context, model, actions } = p;
  const [creating, setCreating] = useState(false);
  const { create, catalog, area } = sourceDetails(p);
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const open = () => {
    setCreating(true);
  };
  const close = () => {
    setCreating(false);
  };
  const crumbs = [
    { label: t("home"), href: "#" },
    { label: area, ...(catalog ? { href: catalog.areaHref } : {}) },
  ];
  return (
    <>
      <Header
        title={model.title}
        className="mb-0"
        breadcrumbs={<Breadcrumb items={crumbs} />}
        actions={
          <ListActions context={context} catalog={catalog} actions={actions} onCreate={create ? open : undefined} />
        }
      />
      <ListSettingsSheet context={context} {...(actions ? { actions } : {})} />
      {creating && create ? (
        <CreateSheet context={context} create={create} close={close} onChanged={actions?.onChanged} />
      ) : null}
    </>
  );
}
