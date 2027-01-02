import { useState } from "react";
import {
  createRequestId,
  jsonObject,
  record,
  type JsonValue,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiObjectModel,
} from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { t } from "./messages.ts";

function useConfirmation(context: UiComponentContext, actions: ObjectEditActions) {
  const { ref, revision } = actions.loaded.model;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"confirmation-conflict" | "confirmation-failed">();
  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    const result = record(
      await context
        .invoke(
          "graph.write",
          {
            key: createRequestId(),
            writes: [
              { type: actions.loaded.prefix, action: "confirm", input: { id: ref.id, expectedVersion: revision } },
            ],
          },
          context.signal,
        )
        .catch(() => null),
    );
    setBusy(false);
    if (result?.outcome === "committed") actions.onChanged();
    else {
      const problems = result?.problems;
      const stale =
        Array.isArray(problems) && problems.some((item: unknown) => record(item)?.code === "version_conflict");
      setError(stale ? "confirmation-conflict" : "confirmation-failed");
    }
  };
  return { busy, error, confirm };
}

function readConfirmation(raw: JsonValue | undefined, revision: number) {
  const value = jsonObject(raw);
  if (value?.version !== revision || typeof value.by !== "string" || typeof value.at !== "string") return;
  return { by: value.by, date: value.at.slice(0, 10) };
}

function hasCardGrounding(model: UiObjectModel): boolean {
  const blocks = model.schema.grounding?.blocks;
  if (!blocks?.length) return true;
  const rows = model.fragmentStatements ?? [];
  return rows.some((raw) => {
    const row = record(raw);
    const stmt = record(row?.statement);
    const grounds = row?.grounds;
    return Boolean(
      stmt &&
      stmt.freshness === "fresh" &&
      stmt.acceptance !== "rejected" &&
      stmt.acceptance !== "needs-review" &&
      Array.isArray(grounds) &&
      grounds.length > 0,
    );
  });
}

export function Confirmation({ context, actions }: { context: UiComponentContext; actions: ObjectEditActions }) {
  const { loaded } = actions;
  const { revision } = loaded.model;
  const value = readConfirmation(loaded.rawEntity.confirmation, revision);
  const { busy, error, confirm } = useConfirmation(context, actions);

  if (value) {
    return <span title={value.by}>{t("confirmation-done", { date: value.date })}</span>;
  }
  if (!revision || !hasCardGrounding(loaded.model) || !context.operations.some((item) => item.name === "graph.write")) {
    return null;
  }

  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          void confirm();
        }}
      >
        {t("confirm-version")}
      </Button>
      {error ? <Alert variant="problem">{t(error)}</Alert> : null}
    </>
  );
}
