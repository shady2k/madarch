import { useState, type ReactElement, type ReactNode } from "react";
import { declaredValueLabel, lookupLabel } from "@madarch/contract-i18n";
import {
  provenanceProps,
  type JsonValue,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiMetadataLineProps,
  type UiObjectBinding,
  type UiBadgeProps,
  type UiObjectModel,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiRecordSummaryItem,
  type UiRecordSummaryProps,
} from "@madarch/contract-ui";
import { AroundRelations } from "./around.tsx";
import { EmbeddedRelationsEditor, TitleActions, type ObjectEditActions } from "./edit-actions.tsx";
import type { ListTitleProps } from "./list-title.tsx";
import { EmbedItemView } from "./embed-view.tsx";
import { extractLabelMap, FormatValue, safeText } from "./format-value.tsx";
import { HeaderKeyControl, KeyCopyButton } from "./key-copy.tsx";
import { fieldLabel, t } from "./messages.ts";

export { FormatValue };

interface RegionBaseProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
}

const BADGE_SPEC = {
  fresh: { variant: "neutral", key: "translation-active" },
  stale: { variant: "attention", key: "translation-stale" },
  missing: { variant: "outline", key: "translation-missing" },
  disabled: { variant: "outline", key: "translation-original" },
} as const;

function renderTranslationBadge(context: UiComponentContext, actions?: ObjectEditActions): ReactElement | undefined {
  const tr = actions?.loaded.translation;
  if (!tr || tr.status === "none" || context.hasReactComponent?.("ui.badge") === false) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const spec = BADGE_SPEC[tr.status];
  const lang = tr.status === "fresh" ? (tr.targetLang ?? "") : tr.contentLanguage;
  return <Badge variant={spec.variant}>{t(spec.key, { lang })}</Badge>;
}

function statusValue(
  model: UiObjectModel,
  binding: UiObjectBinding,
): { readonly value: string; readonly label: string } | undefined {
  const value = model.properties.status;
  if (typeof value !== "string" || !value) return undefined;
  const label = lookupLabel(`entity.${binding.owner}`, binding.collection.locales, `value-${value}`);
  return label ? { value, label } : undefined;
}

function renderStatusBadge(
  context: UiComponentContext,
  model: UiObjectModel,
  binding: UiObjectBinding,
): ReactElement | undefined {
  const status = statusValue(model, binding);
  if (!status || context.hasReactComponent?.("ui.badge") === false) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="outline">{status.label}</Badge>;
}

function metadataContent(
  context: UiComponentContext,
  binding: UiObjectBinding,
  model: UiObjectModel,
  actions?: ObjectEditActions,
): ReactNode {
  const prov = actions ? provenanceProps(actions.loaded.rawEntity) : undefined;
  const trBadge = renderTranslationBadge(context, actions);
  const statusBadge = renderStatusBadge(context, model, binding);
  if (!prov)
    return statusBadge && trBadge ? (
      <>
        {statusBadge}
        {trBadge}
      </>
    ) : (
      (statusBadge ?? trBadge)
    );
  const Provenance = context.component("ui.provenance-badge");
  return (
    <>
      {statusBadge}
      <Provenance {...prov} />
      {trBadge}
    </>
  );
}

function renderHeaderMetadata(
  context: UiComponentContext,
  binding: UiObjectBinding,
  model: UiObjectModel,
  actions?: ObjectEditActions,
): ReactNode {
  const content = metadataContent(context, binding, model, actions);
  if (!content || !context.hasReactComponent?.("ui.metadata-line")) return content;
  const MetadataLine = context.component<UiMetadataLineProps>("ui.metadata-line");
  return <MetadataLine>{content}</MetadataLine>;
}

export function TitleRegion({ context, model, binding, actions }: RegionBaseProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const metadata = renderHeaderMetadata(context, binding, model, actions);
  const titleControl = HeaderKeyControl({ context, model, binding });
  const crumbs = [{ label: t("home"), href: "#" }, { label: binding.collection.label }];
  const headerActions = <TitleActions context={context} {...(actions ? { actions } : {})} />;
  if (context.hasReactComponent?.("ui.record-header") === true) {
    const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
    return (
      <div data-region="title">
        <RecordHeader
          variant="entity"
          title={model.title}
          trail={crumbs}
          {...(metadata ? { metadata } : {})}
          {...(titleControl ? { titleControl } : {})}
          actions={headerActions}
        />
      </div>
    );
  }
  return (
    <div data-region="title">
      <PageHeader
        variant="entity"
        title={model.title}
        breadcrumbs={<Breadcrumb items={crumbs} />}
        {...(metadata ? { metadata } : {})}
        {...(titleControl ? { titleControl } : {})}
        actions={headerActions}
      />
    </div>
  );
}

type PropertyItem = { id: string; label: string; value: ReactNode; type?: string };
type PropertiesProps = RegionBaseProps & { readonly excludedFields?: ReadonlySet<string> };

function isTechnicalKeyField(p: PropertiesProps, field: string): boolean {
  return Boolean(p.model.schema.keyFields?.includes(field) && p.model.schema.fieldRules[field]?.technical);
}

function valueWithKeyCopy(p: PropertiesProps, item: PropertyItem, value: JsonValue): ReactNode {
  if (typeof value !== "string" || !value || !isTechnicalKeyField(p, item.id)) return item.value;
  return (
    <>
      {item.value} <KeyCopyButton context={p.context} value={value} label={item.label} />
    </>
  );
}

function propertyDisplay(
  binding: PropertiesProps["binding"],
  key: string,
  value: JsonValue,
  values: readonly string[] | undefined,
): string {
  if (typeof value === "string" && value && (binding.collection.enumFields?.includes(key) || values?.includes(value))) {
    return declaredValueLabel(binding.owner, binding.collection.locales, value);
  }
  return safeText(value);
}

function propertyItem(p: PropertiesProps, key: string, value: JsonValue): { item: PropertyItem; technical: boolean } {
  const rule = p.model.schema.fieldRules[key];
  const base = {
    id: key,
    label: fieldLabel(key, p.binding.owner, p.binding.collection.locales),
    value: propertyDisplay(p.binding, key, value, rule?.values),
  };
  return {
    item: {
      ...base,
      value: valueWithKeyCopy(p, base, value),
      ...(typeof rule?.type === "string" ? { type: rule.type } : {}),
    },
    technical: Boolean(rule?.technical),
  };
}

function propertyItems(p: PropertiesProps) {
  const primary: PropertyItem[] = [];
  const technical: PropertyItem[] = [];
  for (const [key, value] of Object.entries(p.model.properties)) {
    if (p.excludedFields?.has(key)) continue;
    const { item, technical: isTechnical } = propertyItem(p, key, value);
    if (isTechnical) technical.push(item);
    else primary.push(item);
  }
  return { primary, technical };
}

function summaryItems(items: readonly PropertyItem[]): readonly UiRecordSummaryItem[] {
  return items.map((item) => ({
    id: item.id,
    label: item.label,
    value: item.value,
    ...(item.type ? { type: item.type } : {}),
  }));
}

export function PropertiesRegion(p: PropertiesProps): ReactElement {
  const { context } = p;
  const { primary, technical } = propertyItems(p);
  if (context.hasReactComponent?.("ui.record-summary") === true) {
    const RecordSummary = context.component<UiRecordSummaryProps>("ui.record-summary");
    return (
      <section data-region="properties" className="flex flex-col gap-2">
        <RecordSummary
          items={summaryItems(primary)}
          technicalItems={summaryItems(technical)}
          technicalLabel={t("technical-properties")}
        />
      </section>
    );
  }
  const DefinitionList = context.component("ui.definition-list");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <section data-region="properties" className="flex flex-col gap-2">
      {primary.length ? (
        <>
          <PageHeader variant="section" title={t("properties")} />
          <DefinitionList items={primary} />
        </>
      ) : null}
      {technical.length ? (
        <div data-region="technical-properties">
          <Disclosure label={t("technical-properties")}>
            <DefinitionList items={technical} />
          </Disclosure>
        </div>
      ) : null}
    </section>
  );
}

function wrapRecordSummary(context: UiComponentContext, content: ReactElement): ReactElement {
  if (context.hasReactComponent?.("ui.record-summary") !== true) return content;
  const RecordSummary = context.component<UiRecordSummaryProps>("ui.record-summary");
  return <RecordSummary>{content}</RecordSummary>;
}

function renderBodyValue(
  context: UiComponentContext,
  binding: UiObjectBinding,
  item: Extract<UiObjectModel["body"][number], { kind: "value" }>,
  labelMap: ReadonlyMap<string, string>,
): ReactElement {
  return (
    <div key={item.id} data-body-item={item.id}>
      <FormatValue
        context={context}
        format={item.format}
        value={item.value}
        title={fieldLabel(item.id, binding.owner, binding.collection.locales)}
        {...(labelMap.size ? { labelMap } : {})}
      />
    </div>
  );
}

function buildListLead(
  context: UiComponentContext,
  binding: UiObjectBinding,
  valueItems: readonly Extract<UiObjectModel["body"][number], { kind: "value" }>[],
  labelMap: ReadonlyMap<string, string>,
): ReactElement {
  return wrapRecordSummary(
    context,
    <div className="flex flex-col gap-3">
      {valueItems.map((item) => renderBodyValue(context, binding, item, labelMap))}
    </div>,
  );
}

export function BodyRegion({
  context,
  model,
  binding,
  listTitle,
}: Omit<RegionBaseProps, "actions"> & { readonly listTitle?: ListTitleProps | undefined }): ReactElement {
  const valueItems = model.body.filter((item) => item.kind === "value");
  const labelMap = extractLabelMap(valueItems);
  const hoist = Boolean(
    listTitle && valueItems.length > 0 && model.body.some((item) => item.kind === "embed" && item.id === "self-embed"),
  );
  const effectiveListTitle =
    hoist && listTitle ? { ...listTitle, lead: buildListLead(context, binding, valueItems, labelMap) } : listTitle;
  const items = hoist ? model.body.filter((item) => item.kind !== "value") : model.body;
  const section = (
    <section data-region="body" className="flex flex-col gap-3">
      {items.map((item) =>
        item.kind === "embed" ? (
          <EmbedItemView
            key={item.id}
            context={context}
            item={item}
            parentRef={model.ref}
            listTitle={item.id === "self-embed" ? effectiveListTitle : undefined}
          />
        ) : (
          renderBodyValue(context, binding, item, labelMap)
        ),
      )}
    </section>
  );
  return hoist ? section : wrapRecordSummary(context, section);
}

function RelationsEditorToggle({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: ObjectEditActions;
}) {
  const [open, setOpen] = useState(false);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2" data-region="relations-editor-toggle">
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          onClick={() => {
            setOpen((current) => !current);
          }}
        >
          {open ? t("hide-relations-editor") : t("manage-relations")}
        </Button>
      </div>
      {open ? <EmbeddedRelationsEditor context={context} actions={actions} /> : null}
    </div>
  );
}

function canManageRelations(context: UiComponentContext, prefix: string): boolean {
  return (
    context.hasReactComponent?.("ui.relations") === true &&
    context.operations.some((op) => op.name === `${prefix}.relation.link` || op.name === `${prefix}.relation.unlink`)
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
}): ReactElement | null {
  const editor = actions && canManageRelations(context, actions.loaded.prefix) ? actions : undefined;
  const hasAround = model.relations.length > 0;
  if (!hasAround && !editor) return null;
  return (
    <section data-region="relations" className="flex flex-col gap-3">
      {hasAround ? <AroundRelations context={context} model={model} /> : null}
      {editor ? <RelationsEditorToggle context={context} actions={editor} /> : null}
    </section>
  );
}
