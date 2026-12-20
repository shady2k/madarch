import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext, type UiComponentNode } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Badge,
  BulletList,
  Button,
  InlineGroup,
  ListItem,
  Paragraph,
  Stack,
  Text,
  TextLink,
} from "@madarch/ui-primitives";
import { AddRelationForm } from "./relation-add-form.tsx";
import { SlotHost } from "./slot-host.tsx";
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
  edge,
  side,
  canUnlink,
  onUnlink,
}: {
  readonly edge: EdgeRow;
  readonly side: "fromId" | "toId";
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}): ReactElement {
  return (
    <ListItem>
      <InlineGroup gap={2} className="items-center">
        <Badge>{edge.relationType}</Badge>
        <Text>{edge[side]}</Text>
        {edge.note ? <Text className="text-muted">{`— ${edge.note}`}</Text> : null}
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
      </InlineGroup>
    </ListItem>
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
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: `object-edges-${side}`,
      props: {
        title,
        content: edges.length ? (
          <BulletList>
            {edges.map((edge) => (
              <EdgeItem key={edge.id} edge={edge} side={side} canUnlink={canUnlink} onUnlink={onUnlink} />
            ))}
          </BulletList>
        ) : (
          <Paragraph className="text-small text-muted">{t("no-relations")}</Paragraph>
        ),
      },
    }),
    [title, edges, side, canUnlink, onUnlink],
  );
  return <SlotHost context={context} node={node} />;
}

function useUnlink(context: UiComponentContext, prefix: string, onChanged: () => void) {
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const handleUnlink = (edge: EdgeRow) => {
    setUnlinkError(null);
    const input = {
      requestId: crypto.randomUUID(),
      relationType: edge.relationType,
      fromId: edge.fromId,
      toId: edge.toId,
    };
    void context
      .invoke(`${prefix}.relation.unlink`, input, context.signal)
      .then(onChanged)
      .catch((err: unknown) => {
        setUnlinkError(err instanceof Error ? err.message : "Failed to unlink.");
      });
  };
  return { unlinkError, handleUnlink };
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
  const { unlinkError, handleUnlink } = useUnlink(context, prefix, onChanged);
  const canLink = context.operations.some((op) => op.name === `${prefix}.relation.link`);
  const canUnlink = context.operations.some((op) => op.name === `${prefix}.relation.unlink`);
  const outEdges = useMemo(() => parseEdges(outgoing), [outgoing]);
  const inEdges = useMemo(() => parseEdges(incoming), [incoming]);
  const hasRel = Boolean(schema && (schema.relationsOut.length > 0 || schema.relationsIn.length > 0));
  return (
    <Stack gap={3}>
      {unlinkError ? (
        <Alert variant="problem">
          <AlertDescription>{unlinkError}</AlertDescription>
        </Alert>
      ) : null}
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
      <TextLink href={hashHref("collection", `${prefix}.list`)} className="text-small text-muted no-underline">
        {t("back-to-list")}
      </TextLink>
    </Stack>
  );
}
