import { useMemo, type ReactElement } from "react";
import { record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import {
  readPresentation,
  relationLabel,
  relationSources,
  t,
  type RelationDirection,
  type RelationPresentation,
  type RelationSourceMap,
} from "./messages.ts";

export interface EdgeRow {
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
  return (
    <Card title={title} content={<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">{rows}</ul>} />
  );
}

interface FallbackRelationsProps {
  readonly context: UiComponentContext;
  readonly outEdges: readonly EdgeRow[];
  readonly inEdges: readonly EdgeRow[];
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}

export function FallbackRelations({
  context,
  outEdges,
  inEdges,
  canUnlink,
  onUnlink,
}: FallbackRelationsProps): ReactElement | null {
  const sources = useMemo(() => relationSources(context.operations), [context.operations]);
  const preset = readPresentation(context.props?.presentation);
  if (!outEdges.length && !inEdges.length) return null;
  const shared = { context, canUnlink, onUnlink, sources, ...(preset ? { preset } : {}) };
  return (
    <div className="flex flex-col gap-3">
      {outEdges.length ? (
        <FallbackEdgeList {...shared} direction="forward" title={t("outgoing-links")} edges={outEdges} />
      ) : null}
      {inEdges.length ? (
        <FallbackEdgeList {...shared} direction="inverse" title={t("incoming-links")} edges={inEdges} />
      ) : null}
    </div>
  );
}
