import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { ObjectEditForm } from "./object-edit.tsx";
import { TranslationEditForm } from "./translation-edit.tsx";
import { RelationsEditor } from "./relations-editor.tsx";
import { returnHref } from "./return-href.ts";

export interface ObjectEditActions {
  readonly loaded: LoadedObjectModel;
  readonly canEdit: boolean;
  readonly canEditObject: boolean;
  readonly canWriteTranslation: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
  readonly onCloseEdit: () => void;
  readonly onChanged: () => void;
}

export function TitleActions({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions?: ObjectEditActions;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      {actions?.canEdit ? (
        <Button type="button" variant="outline" size="sm" fit onClick={actions.onToggleEdit}>
          {actions.editing ? t("close-edit") : t("edit")}
        </Button>
      ) : null}
      <a href={returnHref(context)}>{t("back-to-list")}</a>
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
        <ObjectEditForm context={context} loaded={loaded} onCancel={onCloseEdit} onSaved={finish} />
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
