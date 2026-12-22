import { relationLabel, t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import { record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { AddRelationForm } from "./relation-add-form.tsx";
import { UnlinkRecovery, useRelationWrite } from "./relation-write.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";

interface EdgeRow {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly targetId: string;
  readonly note?: string;
}

function parseEdge(item: unknown, side: "toId" | "fromId"): EdgeRow | undefined {
  const r = record(item);
  if (!r || r.active === false) return undefined;
  const [rel, fromId, toId] = [r.relationType, r.fromId, r.toId];
  if (![rel, fromId, toId].every((v) => typeof v === "string")) return undefined;
  const [relationType, from, to] = [rel as string, fromId as string, toId as string];
  const id = typeof r.id === "string" ? r.id : `${relationType}:${from}:${to}`;
  const note = typeof r.note === "string" ? { note: r.note } : {};
  return { id, relationType, fromId: from, toId: to, targetId: side === "toId" ? to : from, ...note };
}

export function parseEdges(raw: unknown, side: "toId" | "fromId" = "toId"): EdgeRow[] {
  return Array.isArray(raw) ? raw.map((e) => parseEdge(e, side)).filter((e): e is EdgeRow => e !== undefined) : [];
}

interface FallbackListProps {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly edges: readonly EdgeRow[];
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}

function FallbackEdgeList({ context, title, edges, canUnlink, onUnlink }: FallbackListProps): ReactElement {
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Card
      title={title}
      content={
        edges.length ? (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
            {edges.map((edge) => (
              <li key={edge.id} className="flex flex-wrap items-center gap-2">
                <Badge>{relationLabel(edge.relationType)}</Badge>
                <span className="break-all">{edge.targetId}</span>
                {edge.note ? <span className="text-muted">{`— ${edge.note}`}</span> : null}
                {canUnlink ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onUnlink(edge);
                    }}
                  >
                    {t("delete")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-small text-muted">{t("no-relations")}</p>
        )
      }
    />
  );
}

interface FallbackRelationsProps {
  readonly context: UiComponentContext;
  readonly outEdges: readonly EdgeRow[];
  readonly inEdges: readonly EdgeRow[];
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}

function FallbackRelations({ context, outEdges, inEdges, canUnlink, onUnlink }: FallbackRelationsProps): ReactElement {
  return (
    <div className="flex flex-col gap-3">
      <FallbackEdgeList
        context={context}
        title={t("outgoing-links")}
        edges={outEdges}
        canUnlink={canUnlink}
        onUnlink={onUnlink}
      />
      <FallbackEdgeList
        context={context}
        title={t("incoming-links")}
        edges={inEdges}
        canUnlink={canUnlink}
        onUnlink={onUnlink}
      />
    </div>
  );
}

interface EditorProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly outgoing: unknown;
  readonly incoming: unknown;
  readonly schema: ParsedEditSchema | null;
  readonly onChanged: () => void;
}

export function RelationsEditor(p: EditorProps): ReactElement {
  const { context, prefix, entityId, outgoing, incoming, schema, onChanged } = p;
  const unlink = useRelationWrite({ context, prefix, entityId, action: "unlink", onCommitted: onChanged });
  const handleUnlink = (edge: EdgeRow) => {
    void unlink.run({ relationType: edge.relationType, fromId: edge.fromId, toId: edge.toId });
  };
  const canLink = context.operations.some((op) => op.name === `${prefix}.relation.link`);
  const canUnlink = !unlink.locked && context.operations.some((op) => op.name === `${prefix}.relation.unlink`);
  const outEdges = useMemo(() => parseEdges(outgoing, "toId"), [outgoing]);
  const inEdges = useMemo(() => parseEdges(incoming, "fromId"), [incoming]);
  const hasRel = Boolean(schema && (schema.relationsOut.length > 0 || schema.relationsIn.length > 0));
  const Relations = context.component("view.relations");
  const fallback = () => (
    <FallbackRelations
      context={context}
      outEdges={outEdges}
      inEdges={inEdges}
      canUnlink={canUnlink}
      onUnlink={handleUnlink}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <UnlinkRecovery context={context} unlink={unlink} />
      <Relations
        outgoingEdges={outEdges}
        incomingEdges={inEdges}
        outgoingTitle={t("outgoing-links")}
        incomingTitle={t("incoming-links")}
        canUnlink={canUnlink}
        onUnlink={handleUnlink}
        unlinkLabel={t("delete")}
        fallback={fallback}
      />
      {canLink && hasRel && schema ? (
        <AddRelationForm context={context} prefix={prefix} entityId={entityId} schema={schema} onLinked={onChanged} />
      ) : null}
    </div>
  );
}
