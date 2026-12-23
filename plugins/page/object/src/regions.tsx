import type { ReactElement } from "react";
import {
  relationSources,
  resolveObjectBinding,
  targetHref,
  type UiAlertProps,
  type UiBodyItem,
  type UiComponentContext,
  type UiObjectBinding,
  type UiObjectModel,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { EmbeddedRelationsEditor, ObjectEditPanel, TitleActions, type ObjectEditActions } from "./edit-actions.tsx";
import { FormatValue, safeText } from "./format-value.tsx";
import { fieldLabel, relationLabel, t } from "./messages.ts";

export { FormatValue };

const HEADING_CLS = "m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]";

interface RegionBaseProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
}

export function TitleRegion({ context, model, binding, actions }: RegionBaseProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const crumbs = [{ label: t("home"), href: "#" }, { label: binding.collection.label }];
  return (
    <div data-region="title">
      <PageHeader
        variant="entity"
        title={model.title}
        breadcrumbs={<Breadcrumb items={crumbs} />}
        actions={
          <TitleActions context={context} listOperation={binding.listOperation} {...(actions ? { actions } : {})} />
        }
      />
    </div>
  );
}

export function PropertiesRegion({
  context,
  model,
  binding,
  excludedFields,
  actions,
}: RegionBaseProps & { readonly excludedFields?: ReadonlySet<string> }): ReactElement {
  const items = Object.entries(model.properties)
    .filter(([key]) => !excludedFields?.has(key))
    .map(([key, value]) => ({
      id: key,
      label: fieldLabel(key, binding.owner, binding.collection.locales),
      value: safeText(value),
    }));
  const editPanel = <ObjectEditPanel context={context} {...(actions ? { actions } : {})} />;
  if (!items.length) return <section data-region="properties">{editPanel}</section>;
  const DefinitionList = context.component("ui.definition-list");
  return (
    <section data-region="properties" className="flex flex-col gap-2">
      {editPanel}
      <h2 className={HEADING_CLS}>{t("properties")}</h2>
      <DefinitionList items={items} />
    </section>
  );
}

function EmbedItem({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
}): ReactElement {
  const accessible = resolveObjectBinding(context.operations, item.ref.source.entityKind) !== undefined;
  if (!accessible) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{t("embed-unavailable")}</Alert>;
  }
  const href = targetHref({
    kind: "object",
    ref: item.ref.source,
    ...(item.ref.view ? { view: item.ref.view.id } : {}),
  });
  return (
    <div data-embed-id={item.id} className="rounded-[var(--radius-card)] border border-line p-3">
      <a href={href} className="text-small text-ink underline underline-offset-2">
        {item.ref.source.id}
      </a>
    </div>
  );
}

export function BodyRegion({ context, model, binding }: Omit<RegionBaseProps, "actions">): ReactElement {
  return (
    <section data-region="body" className="flex flex-col gap-3">
      {model.body.map((item) =>
        item.kind === "embed" ? (
          <EmbedItem key={item.id} context={context} item={item} />
        ) : (
          <div key={item.id} data-body-item={item.id}>
            <FormatValue
              context={context}
              format={item.format}
              value={item.value}
              title={fieldLabel(item.id, binding.owner, binding.collection.locales)}
            />
          </div>
        ),
      )}
    </section>
  );
}

function ReadOnlyRelations({
  context,
  model,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
}): ReactElement {
  const sources = relationSources(context.operations);
  return (
    <section data-region="relations" className="flex flex-col gap-2">
      <h2 className={HEADING_CLS}>{t("relations")}</h2>
      {model.relations.length === 0 ? (
        <p className="m-0 text-small text-muted">{t("no-relations")}</p>
      ) : (
        <ul className="m-0 list-none space-y-1 p-0">
          {model.relations.map((rel, idx) => {
            const dir = rel.direction === "out" ? "forward" : "inverse";
            const relTitle = relationLabel(rel.key, dir, sources);
            const href = targetHref({ kind: "object", ref: rel.target });
            return (
              <li key={`${rel.direction}:${rel.key}:${rel.target.id}:${String(idx)}`} className="text-small">
                <span className="text-muted">{relTitle}: </span>
                <a href={href} className="text-ink underline underline-offset-2">
                  {rel.label}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function RelationsRegion({
  context,
  model,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly actions?: ObjectEditActions;
}): ReactElement {
  if (actions && context.hasReactComponent?.("view.object")) {
    return (
      <section data-region="relations" className="flex flex-col gap-2">
        <EmbeddedRelationsEditor context={context} actions={actions} />
      </section>
    );
  }
  return <ReadOnlyRelations context={context} model={model} />;
}
