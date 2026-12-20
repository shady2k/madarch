import { useMemo, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Badge,
  BulletList,
  Button,
  InlineGroup,
  ListItem,
  Paragraph,
  SectionTitle,
  Stack,
  Text,
  TextLink,
} from "@madarch/ui-primitives";
import { AddRelationForm } from "./relation-add-form.tsx";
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
            Удалить
          </Button>
        ) : null}
      </InlineGroup>
    </ListItem>
  );
}

function EdgeList({
  title,
  edges,
  side,
  canUnlink,
  onUnlink,
}: {
  readonly title: string;
  readonly edges: readonly EdgeRow[];
  readonly side: "fromId" | "toId";
  readonly canUnlink: boolean;
  readonly onUnlink: (edge: EdgeRow) => void;
}): ReactElement {
  return (
    <section className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={2}>
        <SectionTitle>{title}</SectionTitle>
        {edges.length ? (
          <BulletList>
            {edges.map((edge) => (
              <EdgeItem key={edge.id} edge={edge} side={side} canUnlink={canUnlink} onUnlink={onUnlink} />
            ))}
          </BulletList>
        ) : (
          <Paragraph className="text-small text-muted">Нет связей.</Paragraph>
        )}
      </Stack>
    </section>
  );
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

export function RelationsEditor({
  context,
  prefix,
  entityId,
  outgoing,
  incoming,
  schema,
  onChanged,
}: EditorProps): ReactElement {
  const { unlinkError, handleUnlink } = useUnlink(context, prefix, onChanged);
  const canLink = context.operations.some((op) => op.name === `${prefix}.relation.link`);
  const canUnlink = context.operations.some((op) => op.name === `${prefix}.relation.unlink`);
  const outEdges = useMemo(() => parseEdges(outgoing), [outgoing]);
  const inEdges = useMemo(() => parseEdges(incoming), [incoming]);
  const hasRel = Boolean(schema && (schema.relationsOut.length > 0 || schema.relationsIn.length > 0));
  return (
    <Stack gap={3} className="ui-relations-editor">
      {unlinkError ? (
        <Alert variant="problem">
          <AlertDescription>{unlinkError}</AlertDescription>
        </Alert>
      ) : null}
      <EdgeList title="Исходящие связи" edges={outEdges} side="toId" canUnlink={canUnlink} onUnlink={handleUnlink} />
      <EdgeList title="Входящие связи" edges={inEdges} side="fromId" canUnlink={canUnlink} onUnlink={handleUnlink} />
      {canLink && hasRel && schema ? (
        <AddRelationForm context={context} prefix={prefix} entityId={entityId} schema={schema} onLinked={onChanged} />
      ) : null}
      <TextLink href={hashHref("collection", `${prefix}.list`)} className="text-small text-muted no-underline">
        К списку
      </TextLink>
    </Stack>
  );
}
