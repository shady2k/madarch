import { t } from "./messages.ts";
import { useEffect, useMemo, useRef, type ReactElement } from "react";
import {
  hashHref,
  record,
  text,
  type RelationReference,
  type UiComponentContext,
  type UiComponentNode,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { Stack } from "@madarch/ui-primitives";

function reference(value: unknown): RelationReference | undefined {
  const row = record(value);
  if (typeof row?.id !== "string") return undefined;
  return {
    id: row.id,
    ...(typeof row.collection === "string" ? { collection: row.collection } : {}),
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    ...(typeof row.relation === "string" ? { relation: row.relation } : {}),
  };
}

function toCardItem(entry: unknown) {
  const target = reference(entry);
  if (!target) return { label: text(entry) };
  const label = target.label ?? target.id;
  const href = target.collection ? hashHref("collection", target.collection, target.id) : undefined;
  const meta = target.relation ? `(${target.relation})` : undefined;
  return { label, ...(href ? { href } : {}), ...(meta ? { meta } : {}) };
}

function CardSlot({
  context,
  node,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void context.renderComponent(node, context.signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [context, node]);
  return <div ref={ref} />;
}

function RelationGroup({
  context,
  id,
  label,
  references,
}: {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly label: string;
  readonly references: unknown;
}): ReactElement {
  const node = useMemo<UiComponentNode>(() => {
    const entries: unknown[] = Array.isArray(references) ? references : [];
    return {
      componentId: "ui.card",
      instanceId: `relations-${id}`,
      props: { title: label, items: entries.map(toCardItem), emptyMessage: "No links." },
    };
  }, [id, label, references]);
  return <CardSlot context={context} node={node} />;
}

export default function RelationsView({ context }: UiReactComponentProps): ReactElement {
  return (
    <aside aria-label={t("relations")} className="ui-relations-view">
      <Stack gap={3}>
        <RelationGroup
          context={context}
          id="outgoing"
          label={t("outgoing-links")}
          references={context.props?.outgoing}
        />
        <RelationGroup context={context} id="incoming" label={t("backlinks")} references={context.props?.incoming} />
      </Stack>
    </aside>
  );
}
