import { useState } from "react";
import { createRequestId, invokeFormWrite, record, type UiAlertProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { t } from "./messages.ts";

export function Confirmation({ context, actions }: { context: UiComponentContext; actions: ObjectEditActions }) {
  const { loaded, onChanged } = actions;
  const { revision, ref } = loaded.model;
  const operation = `${loaded.prefix}.confirm`;
  const value = record(loaded.rawEntity.confirmation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"confirmation-conflict" | "confirmation-failed">();
  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");

  if (value?.version === revision && typeof value.by === "string" && typeof value.at === "string") {
    return <span title={value.by}>{t("confirmation-done", { date: value.at.slice(0, 10) })}</span>;
  }
  if (!revision || !context.operations.some((item) => item.name === operation)) return null;

  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    let conflict = false;
    const outcome = await invokeFormWrite(async () => {
      const result = await context.invoke(operation, {
        id: ref.id,
        expectedVersion: revision,
        requestId: createRequestId(),
      }, context.signal);
      conflict = record(result)?.conflict === "version";
      return result;
    });
    setBusy(false);
    if (outcome === "committed") onChanged();
    else setError(conflict ? "confirmation-conflict" : "confirmation-failed");
  };

  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => { void confirm(); }}>{t("confirm-version")}</Button>
      {error ? <Alert variant="problem">{t(error)}</Alert> : null}
    </>
  );
}
