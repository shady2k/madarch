import { t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import { hashHref, record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { AddRelationForm } from "./relation-add-form.tsx";
import { UnlinkRecovery, useRelationWrite } from "./relation-write.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";

interface EdgeRow {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note?: string;
}

function parseEdge(item: unknown): EdgeRow | undefined {
  const r = record(item);
  if (!r) return undefined;
  const [rel, fromId, toId] = [r.relationType, r.fromId, r.toId];
  if (typeof rel !== "string" || typeof fromId !== "string" || typeof toId !== "string") return undefined;
  const id = typeof r.id === "string" ? r.id : `${rel}:${fromId}:${toId}`;
  return { id, relationType: rel, fromId, toId, ...(typeof r.note === "string" ? { note: r.note } : {}) };
}

function parseEdges(raw: unknown): EdgeRow[] {
  return Array.isArray(raw) ? raw.map(parseEdge).filter((e): e is EdgeRow => e !== undefined) : [];
}

function EdgeItem({
  context,
  edge,
  side,
  canUnlink,
  onUnlink,
}: {
  readonly context: UiComponentContext;
  readonly edge: EdgeRow;
  readonly side: "fromId" | "toId";
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{edge.relationType}</Badge>
        <span>{edge[side]}</span>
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
      </div>
    </li>
  );
}

interface EdgeListProps {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly edges: readonly EdgeRow[];
  readonly side: "fromId" | "toId";
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}
function EdgeList({ context, title, edges, side, canUnlink, onUnlink }: EdgeListProps): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card
      title={title}
      content={
        edges.length ? (
          <ul className="m-0 list-disc space-y-1 pl-5">
            {edges.map((edge) => (
              <EdgeItem
                key={edge.id}
                context={context}
                edge={edge}
                side={side}
                canUnlink={canUnlink}
                onUnlink={onUnlink}
              />
            ))}
          </ul>
        ) : (
          <p className="m-0 text-small text-muted">{t("no-relations")}</p>
        )
      }
    />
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
  const handleUnlink = ({ relationType, fromId, toId }: EdgeRow) => {
    void unlink.run({ relationType, fromId, toId });
  };
  const canLink = context.operations.some((op) => op.name === `${prefix}.relation.link`);
  const canUnlink = !unlink.locked && context.operations.some((op) => op.name === `${prefix}.relation.unlink`);
  const outEdges = useMemo(() => parseEdges(outgoing), [outgoing]);
  const inEdges = useMemo(() => parseEdges(incoming), [incoming]);
  const hasRel = Boolean(schema && (schema.relationsOut.length > 0 || schema.relationsIn.length > 0));
  return (
    <div className="flex flex-col gap-3">
      <UnlinkRecovery context={context} unlink={unlink} />
      <EdgeList
        context={context}
        title={t("outgoing-links")}
        edges={outEdges}
        side="toId"
        canUnlink={canUnlink}
        onUnlink={handleUnlink}
      />
      <EdgeList
        context={context}
        title={t("incoming-links")}
        edges={inEdges}
        side="fromId"
        canUnlink={canUnlink}
        onUnlink={handleUnlink}
      />
      {canLink && hasRel && schema ? (
        <AddRelationForm context={context} prefix={prefix} entityId={entityId} schema={schema} onLinked={onChanged} />
      ) : null}
      <a href={hashHref("collection", `${prefix}.list`)} className="text-small text-muted no-underline hover:text-ink">
        {t("back-to-list")}
      </a>
    </div>
  );
}
