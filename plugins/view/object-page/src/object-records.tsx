import { type ReactElement } from "react";
import type { UiObjectCardContext } from "@madarch/contract-ui";
import type { BodyProps, readViewMeta } from "./record-view-meta.ts";
import { ObjectEditForm } from "./edit-form.tsx";
import { cardExtensionView, type cardExtensions } from "./object-extensions.tsx";
import { RelationsEditor } from "./relations-editor.tsx";
import { ObjectDetails } from "./sections.tsx";
import { MilestoneWork } from "./summary-card.tsx";

type DetailsProps = BodyProps & {
  readonly entries: ReturnType<typeof cardExtensions>["entries"];
  readonly card: UiObjectCardContext | undefined;
  readonly editing: boolean;
  readonly tab: string;
  readonly meta: ReturnType<typeof readViewMeta>;
  readonly onClose: () => void;
};

function EditPanel(p: DetailsProps): ReactElement | null {
  if (!p.editing || !p.schema) return null;
  return (
    <ObjectEditForm
      context={p.context}
      prefix={p.target.prefix}
      metadata={p.target.metadata}
      id={p.target.id}
      entity={p.loaded.entity}
      schema={p.schema}
      onCancel={p.onClose}
      onSaved={() => {
        p.onClose();
        p.onChanged();
      }}
    />
  );
}

export function ObjectRecords(p: DetailsProps): ReactElement {
  const milestone = p.target.prefix === "milestone";
  const { context, revision, target, loaded, meta, schema, onChanged, tab } = p;
  const identity = { context, revision, id: target.id };
  const fields = { entity: loaded.entity, metadata: target.metadata, owner: target.prefix, skip: meta.skip, schema };
  const relations = {
    context,
    entityId: target.id,
    prefix: target.prefix,
    outgoing: meta.outgoing,
    incoming: meta.incoming,
    schema,
    onChanged,
  };
  return (
    <>
      <EditPanel {...p} />
      {milestone && tab === "work" && (
        <MilestoneWork
          {...identity}
          criteria={loaded.entity.criteria}
          criterion={loaded.entity.criterion}
          date={loaded.entity.target_date}
        />
      )}
      {(!milestone || tab === "details") && <ObjectDetails {...identity} {...fields} />}
      <CardBlocks {...p} />
      {(!milestone || tab === "relations") && <RelationsEditor {...relations} />}
    </>
  );
}

function CardBlocks(p: DetailsProps) {
  return p.entries.filter((e) => e.extension.kind === "block").map((e) => cardExtensionView(p.context, p.card, e));
}
