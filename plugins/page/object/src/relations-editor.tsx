import { useMemo, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { parseEditSchema } from "./schema-edit.ts";

export interface EdgeRow {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note?: string;
}

const strOf = (obj: Readonly<Record<string, unknown>> | undefined, key: string): string =>
  typeof obj?.[key] === "string" ? obj[key] : "";

function parseEdge(item: unknown, targetKey: "fromId" | "toId"): EdgeRow | undefined {
  const obj = record(item);
  const [id, relationType, fromId, toId] = [strOf(obj, "id"), strOf(obj, "relationType"), strOf(obj, "fromId"), strOf(obj, "toId")];
  const targetId = targetKey === "toId" ? toId : fromId;
  if (!id || !relationType || !targetId) return undefined;
  const note = strOf(obj, "note");
  return { id, relationType, targetId, fromId, toId, ...(note ? { note } : {}) };
}

function parseEdges(raw: unknown, targetKey: "fromId" | "toId"): readonly EdgeRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const edge = parseEdge(item, targetKey);
    return edge ? [edge] : [];
  });
}

const hasOp = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);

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
  return (
    <div className="flex flex-wrap items-center gap-2">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <Choice
        label={t("relation-type")}
        value={relType}
        options={p.types.map((v) => ({ value: v, label: v }))}
        onChange={setRelType}
      />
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

function AddRelationControls(p: {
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

export function RelationsEditor(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onChanged: () => void;
}): ReactElement {
  const { context, loaded, onChanged } = p;
  const [error, setError] = useState<string | null>(null);
  const outEdges = useMemo(() => parseEdges(loaded.outgoing, "toId"), [loaded.outgoing]);
  const inEdges = useMemo(() => parseEdges(loaded.incoming, "fromId"), [loaded.incoming]);
  const schema = useMemo(() => parseEditSchema(loaded.rawSchema), [loaded.rawSchema]);
  const canLink = hasOp(context, `${loaded.prefix}.relation.link`) && schema.relationsOut.length > 0;
  const canUnlink = hasOp(context, `${loaded.prefix}.relation.unlink`);
  const [Relations, Alert] = [context.component("ui.relations"), context.component<UiAlertProps>("ui.alert")];
  const handleUnlink = async (edge: EdgeRow) => {
    setError(null);
    const input = { relationType: edge.relationType, fromId: edge.fromId, toId: edge.toId, requestId: createRequestId() };
    const outcome = await invokeFormWrite(() => context.invoke(`${loaded.prefix}.relation.unlink`, input, context.signal));
    if (outcome === "committed") onChanged();
    else setError(t("relation-failed"));
  };
  return (
    <div className="flex flex-col gap-3">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <Relations
        owner={loaded.binding.owner}
        outgoingEdges={outEdges}
        incomingEdges={inEdges}
        hideEmpty={false}
        outgoingTitle={t("outgoing")}
        incomingTitle={t("incoming")}
        canUnlink={canUnlink}
        onUnlink={(edge: EdgeRow) => void handleUnlink(edge)}
        unlinkLabel={t("delete")}
      />
      {canLink ? <AddRelationControls context={context} loaded={loaded} types={schema.relationsOut} onChanged={onChanged} /> : null}
    </div>
  );
}
