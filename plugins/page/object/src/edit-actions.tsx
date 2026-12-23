import type { ReactElement } from "react";
import { hashHref, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";

export interface ObjectEditActions {
  readonly loaded: LoadedObjectModel;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
  readonly onCloseEdit: () => void;
  readonly onChanged: () => void;
}

export function TitleActions({
  context,
  listOperation,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly listOperation: string;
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
      <a href={hashHref("collection", listOperation)}>{t("back-to-list")}</a>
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
  if (!actions?.editing || !context.hasReactComponent?.("view.object")) return null;
  const ViewObject = context.component("view.object");
  const { loaded, onCloseEdit, onChanged } = actions;
  return (
    <ViewObject
      mode="edit"
      prefix={loaded.prefix}
      owner={loaded.binding.owner}
      metadata={loaded.binding.collection}
      id={loaded.model.ref.id}
      entity={loaded.rawEntity}
      rawSchema={loaded.rawSchema}
      onCancel={onCloseEdit}
      onSaved={() => {
        onCloseEdit();
        onChanged();
      }}
    />
  );
}

export function EmbeddedRelationsEditor({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions?: ObjectEditActions;
}): ReactElement | null {
  if (!actions || !context.hasReactComponent?.("view.object")) return null;
  const ViewObject = context.component("view.object");
  const { loaded, onChanged } = actions;
  return (
    <ViewObject
      mode="relations"
      prefix={loaded.prefix}
      entityId={loaded.model.ref.id}
      outgoing={loaded.outgoing}
      incoming={loaded.incoming}
      rawSchema={loaded.rawSchema}
      onChanged={onChanged}
    />
  );
}
