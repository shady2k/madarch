import { useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";

function useLinkAction(p: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly onLinked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = async (relType: string, targetId: string) => {
    if (!relType || !targetId.trim() || busy) return;
    setBusy(true);
    setError(null);
    const input = { relationType: relType, fromId: p.entityId, toId: targetId.trim(), requestId: createRequestId() };
    const outcome = await invokeFormWrite(() => p.context.invoke(`${p.prefix}.relation.link`, input, p.context.signal));
    setBusy(false);
    if (outcome === "committed") p.onLinked();
    else setError(t("relation-failed"));
  };
  return { busy, error, link };
}

function AddRelationBox(p: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly types: readonly string[];
  readonly onLinked: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [relType, setRelType] = useState(p.types[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const { busy, error, link } = useLinkAction(p);
  const [Choice, Input, Button, Alert] = [
    p.context.component<UiChoiceMenuProps>("ui.choice-menu"),
    p.context.component<UiInputProps>("ui.input"),
    p.context.component<UiButtonProps>("ui.button"),
    p.context.component<UiAlertProps>("ui.alert"),
  ];
  const opts = p.types.map((v) => ({ value: v, label: v }));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <Choice label={t("relation-type")} value={relType} options={opts} onChange={setRelType} />
      <Input
        type="text"
        value={targetId}
        placeholder={t("target-id")}
        onChange={(e) => {
          setTargetId(e.target.value);
        }}
      />
      <Button type="button" size="sm" disabled={busy || !targetId.trim()} onClick={() => void link(relType, targetId)}>
        {t("add-relation")}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}

export function AddRelationControls(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly types: readonly string[];
  readonly onChanged: () => void;
}): ReactElement {
  const [adding, setAdding] = useState(false);
  if (!adding) {
    const Button = p.context.component<UiButtonProps>("ui.button");
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        fit
        onClick={() => {
          setAdding(true);
        }}
      >
        {t("add-relation")}
      </Button>
    );
  }
  return (
    <AddRelationBox
      context={p.context}
      prefix={p.loaded.prefix}
      entityId={p.loaded.model.ref.id}
      types={p.types}
      onCancel={() => {
        setAdding(false);
      }}
      onLinked={() => {
        setAdding(false);
        p.onChanged();
      }}
    />
  );
}
