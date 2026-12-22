import { useMemo, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { AddRelationForm } from "./relation-add-form.tsx";
import { FallbackRelations, parseEdges, type EdgeRow } from "./relation-fallback.tsx";
import { UnlinkRecovery, useRelationWrite } from "./relation-write.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";

interface EditorProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly outgoing: unknown;
  readonly incoming: unknown;
  readonly schema: ParsedEditSchema | null;
  readonly onChanged: () => void;
}

const hasOp = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
const hasSchemaRel = (schema: ParsedEditSchema | null): schema is ParsedEditSchema =>
  Boolean(schema && (schema.relationsOut.length > 0 || schema.relationsIn.length > 0));

function relationListProps(
  context: UiComponentContext,
  owner: string,
  outEdges: readonly EdgeRow[],
  inEdges: readonly EdgeRow[],
  canUnlink: boolean,
  onUnlink: (edge: EdgeRow) => void,
) {
  const presentation = context.props?.presentation;
  return {
    owner,
    outgoingEdges: outEdges,
    incomingEdges: inEdges,
    hideEmpty: true,
    outgoingTitle: t("outgoing-links"),
    incomingTitle: t("incoming-links"),
    canUnlink,
    onUnlink,
    unlinkLabel: t("delete"),
    ...(presentation ? { presentation } : {}),
  };
}

function AddRelationToggle(p: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly schema: ParsedEditSchema;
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
    <AddRelationForm
      context={p.context}
      prefix={p.prefix}
      entityId={p.entityId}
      schema={p.schema}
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

export function RelationsEditor(p: EditorProps): ReactElement {
  const { context, prefix, entityId, outgoing, incoming, schema, onChanged } = p;
  const unlink = useRelationWrite({ context, prefix, entityId, action: "unlink", onCommitted: onChanged });
  const handleUnlink = (edge: EdgeRow) => {
    void unlink.run({ relationType: edge.relationType, fromId: edge.fromId, toId: edge.toId });
  };
  const canLink = hasOp(context, `${prefix}.relation.link`);
  const canUnlink = !unlink.locked && hasOp(context, `${prefix}.relation.unlink`);
  const outEdges = useMemo(() => parseEdges(outgoing, "toId"), [outgoing]);
  const inEdges = useMemo(() => parseEdges(incoming, "fromId"), [incoming]);
  const hasRelations = Boolean(context.hasReactComponent?.("view.relations"));
  const Relations = context.component("view.relations");
  const fallbackProps = { context, outEdges, inEdges, canUnlink, onUnlink: handleUnlink };
  const relProps = relationListProps(context, prefix, outEdges, inEdges, canUnlink, handleUnlink);
  return (
    <div className="flex flex-col gap-3">
      <UnlinkRecovery context={context} unlink={unlink} />
      {hasRelations ? <Relations {...relProps} /> : <FallbackRelations {...fallbackProps} />}
      {canLink && hasSchemaRel(schema) ? (
        <AddRelationToggle
          context={context}
          prefix={prefix}
          entityId={entityId}
          schema={schema}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}
