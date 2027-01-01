import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  type UiActionBindingProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiIconProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { ObjectEditForm, type PendingEditStore } from "./object-edit.tsx";
import { TranslationEditForm } from "./translation-edit.tsx";
import { RelationsEditor } from "./relations-editor.tsx";
import { returnHref } from "./return-href.ts";

export interface ObjectEditActions {
  readonly loaded: LoadedObjectModel;
  readonly pendingEdits?: PendingEditStore;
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
  const Section = context.component<UiPageHeaderProps>("ui.page-header");
  const { loaded, onCloseEdit, onChanged } = actions;
  const finish = () => {
    onCloseEdit();
    onChanged();
  };
  const lang = loaded.translation.targetLang ?? "";
  return (
    <div className="flex flex-col gap-4">
      {actions.canEditObject ? (
        <ObjectEditForm
          context={context}
          loaded={loaded}
          pendingEdits={actions.pendingEdits}
          onCancel={onCloseEdit}
          onSaved={finish}
          onNewIntent={onChanged}
          plain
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
    <Button type="button" variant="outline" size="sm" fit>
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
    return <ActionBinding href={href} variant="ghost" size="sm" label={label} />;
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} variant="ghost" size="sm">
      {label}
    </Button>
  );
}

function BackToListAction({ context }: { readonly context: UiComponentContext }): ReactElement {
  const href = returnHref(context);
  if (context.hasReactComponent?.("ui.action-binding") === true) {
    const ActionBinding = context.component<UiActionBindingProps>("ui.action-binding");
    return <ActionBinding href={href} variant="link" size="sm" label={t("back-to-list")} />;
  }
  return <a href={href}>{t("back-to-list")}</a>;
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
    <div className="flex flex-wrap items-center gap-2">
      {actions?.canEdit ? <EditDialog context={context} actions={actions} /> : null}
      {actions && catalog ? <AboutTypeAction context={context} href={catalog.typeHref} /> : null}
      <BackToListAction context={context} />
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
  return <RelationsEditor context={context} loaded={actions.loaded} onChanged={actions.onChanged} />;
}
