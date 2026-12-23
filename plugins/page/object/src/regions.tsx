import type { ReactElement } from "react";
import {
  hashHref,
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
import { FormatValue, safeText } from "./format-value.tsx";
import { fieldLabel, relationLabel, t } from "./messages.ts";

export { FormatValue };

const HEADING_CLS = "m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]";

export function TitleRegion({
  context,
  model,
  binding,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const listHref = hashHref("collection", binding.listOperation);
  return (
    <div data-region="title">
      <PageHeader
        variant="entity"
        title={model.title}
        breadcrumbs={<Breadcrumb items={[{ label: t("home"), href: "#" }, { label: binding.collection.label }]} />}
        actions={<a href={listHref}>{t("back-to-list")}</a>}
      />
    </div>
  );
}

export function PropertiesRegion({
  context,
  model,
  binding,
  excludedFields,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly excludedFields?: ReadonlySet<string>;
}): ReactElement {
  const items = Object.entries(model.properties)
    .filter(([key]) => !excludedFields?.has(key))
    .map(([key, value]) => ({
      id: key,
      label: fieldLabel(key, binding.owner, binding.collection.locales),
      value: safeText(value),
    }));
  if (!items.length) return <section data-region="properties" />;
  const DefinitionList = context.component("ui.definition-list");
  return (
    <section data-region="properties" className="flex flex-col gap-2">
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

export function BodyRegion({
  context,
  model,
  binding,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
}): ReactElement {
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

export function RelationsRegion({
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
