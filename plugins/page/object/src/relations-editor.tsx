import { supportsCollectionAction } from "@madarch/contract-ui";
import { useMemo, useState, type ReactElement } from "react";
import {
  jsonObject,
  type JsonObject,
  type JsonValue,
  targetHref,
  type UiRelation,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { usePendingWrite, usePendingWriteStore, type PendingWriteStore } from "./pending-write.ts";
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

const strOf = (obj: JsonObject | undefined, key: string): string => (typeof obj?.[key] === "string" ? obj[key] : "");

function parseEdge(item: JsonValue, targetKey: "fromId" | "toId"): EdgeRow | undefined {
  const obj = jsonObject(item);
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

const isEdgeArray = (raw: JsonValue | undefined): raw is readonly JsonValue[] => Array.isArray(raw);

function parseEdges(
  raw: JsonValue | undefined,
  targetKey: "fromId" | "toId",
  relations: readonly UiRelation[],
): readonly EdgeRow[] {
  if (!isEdgeArray(raw)) return [];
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

function useUnlinkAction(
  context: UiComponentContext,
  loaded: LoadedObjectModel,
  store: PendingWriteStore,
  onChanged: () => void,
) {
  const scope = JSON.stringify(["relation.unlink", loaded.prefix, loaded.model.ref.id]);
  const write = usePendingWrite(store, scope, context);
  const [error, setError] = useState<string | null>(null);
  const unlink = async (edge?: EdgeRow) => {
    const outcome = await write.submit(
      edge && {
        draft: undefined,
        prepare: () => ({
          type: loaded.prefix,
          action: "relation.unlink",
          input: { relationType: edge.relationType, fromId: edge.fromId, toId: edge.toId },
        }),
      },
    );
    if (!outcome) return;
    setError(outcome === "committed" || outcome === "unknown" ? null : t("relation-failed"));
    if (outcome === "committed") onChanged();
  };
  return { error, unlink, pending: write.pending, unknown: write.unknown };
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

function unlinkFeedback(context: UiComponentContext, action: ReturnType<typeof useUnlinkAction>) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (!action.unknown) return action.error ? <Alert variant="problem">{action.error}</Alert> : null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Alert variant="warning">{t("update-unknown")}</Alert>
      <Button
        type="button"
        size="sm"
        onClick={() => {
          void action.unlink();
        }}
      >
        {t("retry-save")}
      </Button>
    </div>
  );
}

function unlinkControls(
  context: UiComponentContext,
  owner: string,
  { outEdges, inEdges }: ReturnType<typeof useEditorRelations>,
  canUnlink: boolean,
  action: ReturnType<typeof useUnlinkAction>,
) {
  const Relations = context.component("ui.relations");
  return (
    <>
      {unlinkFeedback(context, action)}
      <Relations
        bindings={context.props?.relations}
        owner={owner}
        outgoingEdges={outEdges}
        incomingEdges={inEdges}
        hideEmpty
        outgoingTitle={t("outgoing")}
        incomingTitle={t("incoming")}
        canUnlink={canUnlink && !action.pending}
        onUnlink={(edge: EdgeRow) => {
          if (!action.pending) void action.unlink(edge);
        }}
        unlinkLabel={t("delete")}
      />
    </>
  );
}

export function RelationsEditor(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onChanged: () => void;
  readonly pendingRelations?: PendingWriteStore | undefined;
}): ReactElement | null {
  const { context, loaded, onChanged } = p;
  const relations = useEditorRelations(loaded);
  const { outEdges, inEdges, schema, allowedOutTypes } = relations;
  const { canLink, canUnlink } = relationActionAvailability(context, loaded.binding, allowedOutTypes);
  const local = usePendingWriteStore();
  const store = p.pendingRelations ?? local;
  const action = useUnlinkAction(context, loaded, store, onChanged);
  if (!outEdges.length && !inEdges.length && !canLink && !action.pending && !action.error) return null;
  return (
    <div className="flex flex-col gap-3">
      {unlinkControls(context, loaded.binding.owner, relations, canUnlink, action)}
      {canLink ? (
        <AddRelationControls
          key={JSON.stringify([loaded.prefix, loaded.model.ref.id])}
          context={context}
          loaded={loaded}
          pendingRelations={store}
          types={allowedOutTypes}
          endpoints={schema.relationsEndpoints}
          ordered={schema.orderedRelations}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}
