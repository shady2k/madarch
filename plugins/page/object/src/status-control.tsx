import { useRef, useState, type ReactNode } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiComponentContext,
  type UiDropdownMenuProps,
  type UiAlertProps,
} from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { parseEditSchema } from "./schema-edit.ts";
import { fieldLabel, t } from "./messages.ts";
import { lookupLabel } from "@madarch/contract-i18n";

function useStatusWriter(context: UiComponentContext, actions: ObjectEditActions, values: readonly string[]) {
  const { loaded, onChanged } = actions;
  const value = loaded.rawEntity.status;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState(false);
  const update = async (id: string) => {
    if (pending.current || value === id || !values.includes(id)) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    const outcome = await invokeFormWrite(() =>
      context.invoke(
        `${loaded.prefix}.update`,
        {
          id: loaded.model.ref.id,
          expectedVersion: loaded.model.revision,
          patch: { status: id },
          requestId: createRequestId(),
        },
        context.signal,
      ),
    );
    pending.current = false;
    setBusy(false);
    if (outcome === "committed") onChanged();
    else setError(true);
  };
  return { busy, error, update };
}

function statusLabel(binding: ObjectEditActions["loaded"]["binding"], id: string) {
  return lookupLabel(`entity.${binding.owner}`, binding.collection.locales, `value-${id}`) ?? id;
}

function statusField(loaded: ObjectEditActions["loaded"]) {
  return parseEditSchema(loaded.rawSchema).fields.find((field) => field.name === "status" && !field.immutable);
}

const statusValues = (field: ReturnType<typeof statusField>) => field?.values ?? [];

export function StatusControl({
  context,
  actions,
  fallback,
}: {
  readonly context: UiComponentContext;
  readonly actions: ObjectEditActions;
  readonly fallback: ReactNode;
}): ReactNode {
  const { loaded } = actions;
  const field = statusField(loaded);
  const statusWriter = useStatusWriter(context, actions, statusValues(field));
  const value = loaded.rawEntity.status;
  if (!field?.values || !context.hasReactComponent?.("ui.dropdown-menu")) return fallback;
  const Menu = context.component<UiDropdownMenuProps>("ui.dropdown-menu");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const { owner, collection } = loaded.binding;
  const items = field.values.map((id) => ({
    id,
    label: statusLabel(loaded.binding, id),
  }));
  const { busy, error, update } = statusWriter;
  return (
    <>
      <Menu
        compact
        label={fieldLabel(field.name, owner, collection.locales)}
        items={items}
        {...(typeof value === "string" ? { value } : { triggerLabel: t("no-status") })}
        disabled={busy}
        onSelect={(id) => {
          void update(id);
        }}
      />
      {error ? <Alert variant="problem">{t("update-failed")}</Alert> : null}
    </>
  );
}
