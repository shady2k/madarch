import { t } from "./messages.ts";
import { type ReactElement } from "react";
import {
  hashHref,
  record,
  text,
  type RelationReference,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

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

function RelationGroup({
  context,
  label,
  references,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly references: unknown;
}): ReactElement {
  const Card = context.component("ui.card");
  const entries: unknown[] = Array.isArray(references) ? references : [];
  return <Card title={label} items={entries.map(toCardItem)} emptyMessage={t("no-links")} />;
}

export default function RelationsView({ context }: UiReactComponentProps): ReactElement {
  return (
    <aside aria-label={t("relations")} className="ui-relations-view">
      <div className="flex flex-col gap-3">
        <RelationGroup context={context} label={t("outgoing-links")} references={context.props?.outgoing} />
        <RelationGroup context={context} label={t("backlinks")} references={context.props?.incoming} />
      </div>
    </aside>
  );
}
