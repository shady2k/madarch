import { useEffect, useState, type ReactElement } from "react";
import type { UiObjectCardContext, UiTabsProps } from "@madarch/contract-ui";
import type { BodyProps, readViewMeta } from "./record-view-meta.ts";
import { ObjectEditForm } from "./edit-form.tsx";
import { t } from "./messages.ts";
import { activeCardTab, cardExtensionView, type cardExtensions, cardTabLabel } from "./object-extensions.tsx";
import { parseEdges, RelationsEditor } from "./relations-editor.tsx";
import { ObjectDetails } from "./sections.tsx";
import { MilestoneTabs, MilestoneWork } from "./summary-card.tsx";

type DetailsProps = BodyProps & {
  readonly entries: ReturnType<typeof cardExtensions>["entries"];
  readonly card: UiObjectCardContext | undefined;
  readonly editing: boolean;
  readonly meta: ReturnType<typeof readViewMeta>;
  readonly onClose: () => void;
};

function EditPanel(p: DetailsProps): ReactElement | null {
  if (!p.editing || !p.schema) return null;
  return (
    <ObjectEditForm
      context={p.context}
      prefix={p.target.prefix}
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
  const [tab, setTab] = useState("work");
  const milestone = p.target.prefix === "milestone";
  const linkCount = new Set([...parseEdges(p.meta.incoming), ...parseEdges(p.meta.outgoing)].map(({ id }) => id)).size;
  const { context, revision, target, loaded, meta, schema, onChanged } = p;
  const identity = { context, revision, id: target.id };
  const fields = { entity: loaded.entity, metadata: target.metadata, owner: target.prefix, skip: meta.skip };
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
    <CardTabs {...p}>
      <EditPanel {...p} />
      {milestone && <MilestoneTabs context={context} tab={tab} setTab={setTab} count={linkCount} />}
      {milestone && tab === "work" && (
        <MilestoneWork {...identity} criterion={loaded.entity.criterion} date={loaded.entity.target_date} />
      )}
      {(!milestone || tab === "details") && <ObjectDetails {...identity} {...fields} />}
      <CardBlocks {...p} />
      {(!milestone || tab === "relations") && <RelationsEditor {...relations} />}
    </CardTabs>
  );
}

function CardBlocks(p: DetailsProps) {
  return p.entries.filter((e) => e.extension.kind === "block").map((e) => cardExtensionView(p.context, p.card, e));
}

function CardTabs(p: DetailsProps & { readonly children: import("react").ReactNode }) {
  const [selected, setSelected] = useState<string>();
  const tabs = p.entries.filter((e) => e.extension.kind === "tab");
  const active = activeCardTab(tabs, p.editing ? "details" : selected, p.context.objectCardOptions?.defaultTab);
  const activeExtension = tabs.find((e) => e.extensionId === active);
  const Tabs = p.context.component<UiTabsProps>("ui.tabs");
  useEffect(() => {
    if (p.context.discoveryCurrent === true && selected && selected !== active && !p.editing) setSelected("details");
  }, [active, p.context.discoveryCurrent, p.editing, selected]);
  return (
    <>
      {tabs.length > 0 && (
        <Tabs
          activeId={active}
          onSelect={setSelected}
          items={[
            { id: "details", label: t("records-tab") },
            ...tabs.map((e) => ({ id: e.extensionId, label: cardTabLabel(e) })),
          ]}
        />
      )}
      {activeExtension ? cardExtensionView(p.context, p.card, activeExtension) : p.children}
    </>
  );
}
