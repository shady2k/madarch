import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  targetHref,
  type UiDropdownMenuProps,
  type UiActionBindingProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDetailInspectorProps,
  type UiDialogProps,
  type UiIconProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { ObjectEditForm, type PendingEditStore } from "./object-edit.tsx";
import { TranslationEditForm } from "./translation-edit.tsx";
import type { PendingWriteStore } from "./pending-write.ts";
import { RelationsEditor } from "./relations-editor.tsx";
import { returnHref } from "./return-href.ts";

export interface ObjectEditActions {
  readonly loaded: LoadedObjectModel;
  readonly pendingEdits?: PendingEditStore;
  readonly pendingRelations?: PendingWriteStore;
  readonly canEdit: boolean;
  readonly canEditObject: boolean;
  readonly canWriteTranslation: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
  readonly onCloseEdit: () => void;
  readonly onChanged: () => void;
}

function EditDialogBody({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: ObjectEditActions;
}): ReactElement {
  const Inspector = context.component<UiDetailInspectorProps>("ui.detail-inspector");
  const Section = context.component<UiPageHeaderProps>("ui.page-header");
  const { loaded, onCloseEdit, onChanged } = actions;
  const finish = () => {
    onCloseEdit();
    onChanged();
  };
  const singleObjectEdit = actions.canEditObject && !actions.canWriteTranslation;
  const lang = loaded.translation.targetLang ?? "";
  const form = (
    <div className={singleObjectEdit ? "flex min-h-0 flex-1 flex-col gap-4" : "flex flex-col gap-4"}>
      {actions.canEditObject ? (
        <ObjectEditForm
          context={context}
          loaded={loaded}
          pendingEdits={actions.pendingEdits}
          onCancel={onCloseEdit}
          onSaved={finish}
          onNewIntent={onChanged}
          plain
          dialog={singleObjectEdit}
        />
      ) : null}
      {actions.canWriteTranslation ? (
        <>
          {actions.canEditObject ? <Section variant="section" title={t("edit-translation", { lang })} /> : null}
          <TranslationEditForm context={context} loaded={loaded} onSaved={finish} plain />
        </>
      ) : null}
    </div>
  );
  return <Inspector items={[]} form={form} {...(singleObjectEdit ? { className: "min-h-0 flex-1" } : {})} />;
}

function EditDialog({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: ObjectEditActions;
}): ReactElement | null {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  const Button = context.component<UiButtonProps>("ui.button");
  const lang = actions.loaded.translation.targetLang ?? "";
  const title = actions.canEditObject ? t("edit-object") : t("edit-translation", { lang });
  const trigger = (
    <Button type="button" variant="outline" size="sm" fit data-testid="entity-action-edit">
      {t("edit")}
    </Button>
  );
  return (
    <Dialog
      title={title}
      closeLabel={t("close")}
      trigger={trigger}
      open={actions.editing}
      onOpenChange={(open: boolean) => {
        if (open) actions.onToggleEdit();
        else actions.onCloseEdit();
      }}
      size="wide"
    >
      <EditDialogBody context={context} actions={actions} />
    </Dialog>
  );
}

function AboutTypeAction({
  context,
  href,
}: {
  readonly context: UiComponentContext;
  readonly href: string;
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  const label = (
    <>
      <Icon name="info" size={16} />
      {t("about-type")}
    </>
  );
  if (context.hasReactComponent?.("ui.action-binding") === true) {
    const ActionBinding = context.component<UiActionBindingProps>("ui.action-binding");
    return <ActionBinding href={href} variant="ghost" size="sm" label={label} data-testid="entity-action-about-type" />;
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} variant="ghost" size="sm" data-testid="entity-action-about-type">
      {label}
    </Button>
  );
}

export function BackToListAction({
  context,
  listHref,
}: {
  readonly context: UiComponentContext;
  readonly listHref?: string | undefined;
}): ReactElement {
  const href = returnHref(context, listHref);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} variant="link" size="content" icon="arrow-left" fit>
      {t("back-to-list")}
    </Button>
  );
}

function MoreActions({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: ObjectEditActions;
}): ReactElement | null {
  if (!context.hasReactComponent?.("ui.dropdown-menu")) return null;
  const Menu = context.component<UiDropdownMenuProps>("ui.dropdown-menu");
  const Button = context.component<UiButtonProps>("ui.button");
  const label = t("more-actions");
  return (
    <Menu
      label={label}
      align="end"
      items={[{ id: "open-record", label: t("open-record-in-new-tab") }]}
      trigger={
        <Button
          variant="outline"
          size="icon-sm"
          icon="more-horizontal"
          aria-label={label}
          data-testid="entity-action-more"
        />
      }
      onSelect={() => {
        window.open(targetHref({ kind: "object", ref: actions.loaded.model.ref }), "_blank", "noopener,noreferrer");
      }}
    />
  );
}

export function TitleActions({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions?: ObjectEditActions;
}): ReactElement {
  const catalog = actions ? catalogTypeLocation(context.pages, actions.loaded.binding.listOperation) : undefined;
  return (
    <div data-region="title-actions" className="flex flex-wrap items-center gap-2">
      {actions && catalog ? <AboutTypeAction context={context} href={catalog.typeHref} /> : null}
      {actions?.canEdit ? <EditDialog context={context} actions={actions} /> : null}
      {actions ? <MoreActions context={context} actions={actions} /> : null}
    </div>
  );
}

export function ObjectEditPanel({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions?: ObjectEditActions;
}): ReactElement | null {
  if (!actions?.editing) return null;
  const { loaded, onCloseEdit, onChanged } = actions;
  const finish = () => {
    onCloseEdit();
    onChanged();
  };
  return (
    <div className="flex flex-col gap-3">
      {actions.canEditObject ? (
        <ObjectEditForm
          context={context}
          loaded={loaded}
          pendingEdits={actions.pendingEdits}
          onCancel={onCloseEdit}
          onSaved={finish}
          onNewIntent={onChanged}
        />
      ) : null}
      {actions.canWriteTranslation ? <TranslationEditForm context={context} loaded={loaded} onSaved={finish} /> : null}
    </div>
  );
}

export function EmbeddedRelationsEditor({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions?: ObjectEditActions;
}): ReactElement | null {
  if (!actions || !context.hasReactComponent?.("ui.relations")) return null;
  return (
    <RelationsEditor
      context={context}
      loaded={actions.loaded}
      pendingRelations={actions.pendingRelations}
      onChanged={actions.onChanged}
    />
  );
}
