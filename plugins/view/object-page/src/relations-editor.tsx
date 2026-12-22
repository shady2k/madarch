import {
  readPresentation,
  relationLabel,
  relationSources,
  t,
  type RelationDirection,
  type RelationPresentation,
  type RelationSourceMap,
} from "./messages.ts";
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

function parseEdges(raw: unknown, side: "toId" | "fromId" = "toId"): EdgeRow[] {
  return Array.isArray(raw) ? raw.map((e) => parseEdge(e, side)).filter((e): e is EdgeRow => e !== undefined) : [];
}

interface FallbackListProps {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly edges: readonly EdgeRow[];
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
  readonly direction: RelationDirection;
  readonly sources: RelationSourceMap;
  readonly preset?: RelationPresentation;
}

const edgeBadge = (type: string, p: FallbackListProps) =>
  relationLabel(type, { direction: p.direction, sources: p.sources, ...(p.preset ? { preset: p.preset } : {}) });

function FallbackEdgeList(p: FallbackListProps): ReactElement {
  const { context, title, edges, canUnlink, onUnlink } = p;
  const [Card, Badge, Button] = [
    context.component("ui.card"),
    context.component<UiBadgeProps>("ui.badge"),
    context.component<UiButtonProps>("ui.button"),
  ];
  const rows = edges.map((edge) => (
    <li key={edge.id} className="flex flex-wrap items-center gap-2">
      <Badge>{edgeBadge(edge.relationType, p)}</Badge>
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
  ));
  const body = edges.length ? (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">{rows}</ul>
  ) : (
    <p className="m-0 text-small text-muted">{t("no-relations")}</p>
  );
  return <Card title={title} content={body} />;
}

interface FallbackRelationsProps {
  readonly context: UiComponentContext;
  readonly outEdges: readonly EdgeRow[];
  readonly inEdges: readonly EdgeRow[];
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}

function FallbackRelations({ context, outEdges, inEdges, canUnlink, onUnlink }: FallbackRelationsProps): ReactElement {
  const sources = useMemo(() => relationSources(context.operations), [context.operations]);
  const preset = readPresentation(context.props?.presentation);
  const shared = { context, canUnlink, onUnlink, sources, ...(preset ? { preset } : {}) };
  return (
    <div className="flex flex-col gap-3">
      <FallbackEdgeList {...shared} direction="forward" title={t("outgoing-links")} edges={outEdges} />
      <FallbackEdgeList {...shared} direction="inverse" title={t("incoming-links")} edges={inEdges} />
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
    outgoingTitle: t("outgoing-links"),
    incomingTitle: t("incoming-links"),
    canUnlink,
    onUnlink,
    unlinkLabel: t("delete"),
    ...(presentation ? { presentation } : {}),
  };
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
  const Relations = context.component("view.relations");
  const fallbackProps = { context, outEdges, inEdges, canUnlink, onUnlink: handleUnlink };
  const relProps = relationListProps(context, prefix, outEdges, inEdges, canUnlink, handleUnlink);
  return (
    <div className="flex flex-col gap-3">
      <UnlinkRecovery context={context} unlink={unlink} />
      <Relations {...relProps} fallback={() => <FallbackRelations {...fallbackProps} />} />
      {canLink && hasSchemaRel(schema) ? (
        <AddRelationForm context={context} prefix={prefix} entityId={entityId} schema={schema} onLinked={onChanged} />
      ) : null}
    </div>
  );
}
