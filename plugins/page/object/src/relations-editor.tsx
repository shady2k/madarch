import { supportsCollectionAction } from "@madarch/contract-ui";
import { useMemo, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  record,
  targetHref,
  type UiRelation,
  type UiAlertProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { AddRelationControls } from "./relation-add.tsx";
import { allowedRelationsFor, parseEditSchema } from "./schema-edit.ts";

interface EdgeRow {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note?: string;
  readonly targetHref?: string;
  readonly targetTitle?: string;
}

const strOf = (obj: Readonly<Record<string, unknown>> | undefined, key: string): string =>
  typeof obj?.[key] === "string" ? obj[key] : "";

function parseEdge(item: unknown, targetKey: "fromId" | "toId"): EdgeRow | undefined {
  const obj = record(item);
  const [id, relationType, fromId, toId] = [
    strOf(obj, "id"),
    strOf(obj, "relationType"),
    strOf(obj, "fromId"),
    strOf(obj, "toId"),
  ];
  const targetId = targetKey === "toId" ? toId : fromId;
  if (!id || !relationType || !targetId) return undefined;
  const note = strOf(obj, "note");
  return { id, relationType, targetId, fromId, toId, ...(note ? { note } : {}) };
}

function parseEdges(raw: unknown, targetKey: "fromId" | "toId", relations: readonly UiRelation[]): readonly EdgeRow[] {
  if (!Array.isArray(raw)) return [];
  const direction = targetKey === "toId" ? "out" : "in";
  const targets = new Map(relations.filter((rel) => rel.direction === direction).map((rel) => [rel.target.id, rel]));
  return raw.flatMap((item) => {
    const edge = parseEdge(item, targetKey);
    if (!edge) return [];
    const rel = targets.get(edge.targetId);
    if (!rel) return [edge];
    const title = rel.label === edge.targetId ? {} : { targetTitle: rel.label };
    return [{ ...edge, targetHref: targetHref({ kind: "object", ref: rel.target }), ...title }];
  });
}

function useUnlinkAction(context: UiComponentContext, prefix: string, onChanged: () => void) {
  const [error, setError] = useState<string | null>(null);
  const unlink = async (edge: EdgeRow) => {
    setError(null);
    const input = {
      relationType: edge.relationType,
      fromId: edge.fromId,
      toId: edge.toId,
    };
    const outcome = await invokeFormWrite(() =>
      context.invoke(
        "graph.write",
        { key: createRequestId(), writes: [{ type: prefix, action: "relation.unlink", input }] },
        context.signal,
      ),
    );
    if (outcome === "committed") onChanged();
    else setError(t("relation-failed"));
  };
  return { error, unlink };
}

function useEditorRelations(loaded: LoadedObjectModel) {
  const outEdges = useMemo(
    () => parseEdges(loaded.outgoing, "toId", loaded.model.relations),
    [loaded.outgoing, loaded.model.relations],
  );
  const inEdges = useMemo(
    () => parseEdges(loaded.incoming, "fromId", loaded.model.relations),
    [loaded.incoming, loaded.model.relations],
  );
  const schema = useMemo(() => parseEditSchema(loaded.rawSchema), [loaded.rawSchema]);
  const allowedOutTypes = useMemo(
    () => allowedRelationsFor(schema.relationsOut, schema.relationsEndpointValues, loaded.rawEntity),
    [schema.relationsOut, schema.relationsEndpointValues, loaded.rawEntity],
  );
  return { outEdges, inEdges, schema, allowedOutTypes };
}

function relationActionAvailability(
  context: UiComponentContext,
  { listOperation, owner, collection }: LoadedObjectModel["binding"],
  allowed: readonly string[],
) {
  const can = (action: "relation.link" | "relation.unlink") =>
    supportsCollectionAction(context.operations, listOperation, owner, collection.actions, action);
  return { canLink: allowed.length > 0 && can("relation.link"), canUnlink: can("relation.unlink") };
}

export function RelationsEditor(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onChanged: () => void;
}): ReactElement | null {
  const { context, loaded, onChanged } = p;
  const { outEdges, inEdges, schema, allowedOutTypes } = useEditorRelations(loaded);
  const { canLink, canUnlink } = relationActionAvailability(context, loaded.binding, allowedOutTypes);
  const { error, unlink } = useUnlinkAction(context, loaded.prefix, onChanged);
  const [Relations, Alert] = [context.component("ui.relations"), context.component<UiAlertProps>("ui.alert")];
  if (!outEdges.length && !inEdges.length && !canLink) return null;
  return (
    <div className="flex flex-col gap-3">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <Relations
        bindings={context.props?.relations}
        owner={loaded.binding.owner}
        outgoingEdges={outEdges}
        incomingEdges={inEdges}
        hideEmpty
        outgoingTitle={t("outgoing")}
        incomingTitle={t("incoming")}
        canUnlink={canUnlink}
        onUnlink={(edge: EdgeRow) => void unlink(edge)}
        unlinkLabel={t("delete")}
      />
      {canLink ? (
        <AddRelationControls
          context={context}
          loaded={loaded}
          types={allowedOutTypes}
          endpoints={schema.relationsEndpoints}
          ordered={schema.orderedRelations}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}
