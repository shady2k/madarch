import { recordTitle } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { type ReactElement } from "react";
import {
  objectHrefForOperation,
  record,
  text,
  type RelationReference,
  type JsonValue,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { EdgeRelationLists, type EdgeRecord } from "./edge-lists.tsx";
import type { RelationsBindings } from "./messages.ts";

interface RelationsViewProps {
  readonly owner?: string;
  readonly outgoing?: readonly JsonValue[];
  readonly incoming?: readonly JsonValue[];
  readonly outgoingEdges?: readonly EdgeRecord[];
  readonly incomingEdges?: readonly EdgeRecord[];
  readonly hideEmpty?: boolean;
  readonly outgoingTitle?: string;
  readonly incomingTitle?: string;
  readonly canUnlink?: boolean;
  readonly onUnlink?: (edge: EdgeRecord) => void;
  readonly unlinkLabel?: string;
  readonly presentation?: object;
  readonly bindings?: RelationsBindings;
}

function reference(value: JsonValue): RelationReference | undefined {
  const row = record(value);
  if (typeof row?.id !== "string") return undefined;
  return {
    id: row.id,
    ...(typeof row.collection === "string" ? { collection: row.collection } : {}),
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    ...(typeof row.relation === "string" ? { relation: row.relation } : {}),
  };
}

function toCardItem(entry: JsonValue, operations: UiComponentContext["operations"]) {
  const target = reference(entry);
  if (!target) return { label: recordTitle("ui.relations", text(entry)) };
  const label = recordTitle("ui.relations", target.label, target.id);
  const href = target.collection ? objectHrefForOperation(operations, target.collection, target.id) : undefined;
  const meta = target.relation ? `(${target.relation})` : undefined;
  return { label, ...(href ? { href } : {}), ...(meta ? { meta } : {}) };
}

function isReferenceList(value: readonly JsonValue[] | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function RelationGroup({
  context,
  label,
  references,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly references: readonly JsonValue[] | undefined;
}): ReactElement {
  const Card = context.component("ui.card");
  const entries: readonly JsonValue[] = isReferenceList(references) ? references : [];
  return (
    <Card title={label} items={entries.map((e) => toCardItem(e, context.operations))} emptyMessage={t("no-links")} />
  );
}

function referenceKey(entry: JsonValue): string | undefined {
  const ref = reference(entry);
  return ref?.id ? `${ref.collection ?? ""}:${ref.id}` : undefined;
}

function dedupeIncomingReferences(
  outgoing: readonly JsonValue[] | undefined,
  incoming: readonly JsonValue[] | undefined,
): readonly JsonValue[] | undefined {
  if (!isReferenceList(outgoing) || !isReferenceList(incoming)) return incoming;
  const seen = new Set(outgoing.map(referenceKey).filter((key): key is string => Boolean(key)));
  if (!seen.size) return incoming;
  return incoming.filter((entry) => {
    const key = referenceKey(entry);
    return !key || !seen.has(key);
  });
}

export default function RelationsView({
  context,
  props,
}: UiReactComponentProps<RelationsViewProps>): ReactElement | null {
  const merged = (props ?? context.props ?? {}) as RelationsViewProps;
  if (merged.outgoingEdges !== undefined || merged.incomingEdges !== undefined) {
    return <EdgeRelationLists context={context} {...merged} />;
  }
  const incoming = dedupeIncomingReferences(merged.outgoing, merged.incoming);
  return (
    <aside aria-label={t("relations")} className="ui-relations-view">
      <div className="flex flex-col gap-3">
        <RelationGroup context={context} label={t("outgoing-links")} references={merged.outgoing} />
        <RelationGroup context={context} label={t("backlinks")} references={incoming} />
      </div>
    </aside>
  );
}
