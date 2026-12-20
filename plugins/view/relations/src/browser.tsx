import { Fragment, type ReactElement } from "react";
import { hashHref, record, text, type RelationReference, type UiReactComponentProps } from "@madarch/contract-ui";
import { BulletList, ListItem, Paragraph, SectionTitle, Stack, Text, TextLink } from "@madarch/ui-primitives";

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

function RelationRow({ entry }: { readonly entry: unknown }): ReactElement {
  const target = reference(entry);
  if (!target) return <ListItem>{text(entry)}</ListItem>;
  const label = target.label ?? target.id;
  return (
    <ListItem>
      {target.collection ? (
        <TextLink href={hashHref("collection", target.collection, target.id)}>{label}</TextLink>
      ) : (
        <Text>{label}</Text>
      )}
      {target.relation ? <Text className="text-muted">{` (${target.relation})`}</Text> : null}
    </ListItem>
  );
}

function RelationGroup({ label, references }: { readonly label: string; readonly references: unknown }): ReactElement {
  const entries: unknown[] = Array.isArray(references) ? references : [];
  return (
    <section className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={1}>
        <SectionTitle>{label}</SectionTitle>
        <Fragment>
          {entries.length ? (
            <BulletList>
              {entries.map((entry, idx) => (
                <RelationRow key={String(idx)} entry={entry} />
              ))}
            </BulletList>
          ) : (
            <Paragraph className="text-small text-muted">No links.</Paragraph>
          )}
        </Fragment>
      </Stack>
    </section>
  );
}

export default function RelationsView({ context }: UiReactComponentProps): ReactElement {
  return (
    <aside aria-label="Relations" className="ui-relations-view">
      <Stack gap={3}>
        <RelationGroup label="Outgoing links" references={context.props?.outgoing} />
        <RelationGroup label="Backlinks" references={context.props?.incoming} />
      </Stack>
    </aside>
  );
}
