import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { declaredValueLabel, lookupLabel } from "@madarch/contract-i18n";
import {
  hashHref,
  loadQueryHrefs,
  provenanceProps,
  record,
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
import { FormatValue, safeText } from "./format-value.tsx";
import { HeaderKeyControl, KeyCopyButton } from "./key-copy.tsx";
import { FragmentEvidence, fragmentSources, type FragmentAddress } from "./fragment-inspector.tsx";
import { Confirmation } from "./confirmation.tsx";
import { StatusControl } from "./status-control.tsx";
import { fieldLabel, t } from "./messages.ts";

export { FormatValue };

interface RegionBaseProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
  readonly queryHrefs?: ReadonlyMap<string, string>;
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
  const statusBadge = actions?.canEditObject ? (
    <StatusControl context={context} actions={actions} fallback={renderStatusBadge(context, model, binding)} />
  ) : (
    renderStatusBadge(context, model, binding)
  );
  const Provenance = prov ? context.component("ui.provenance-badge") : undefined;
  return (
    <>
      {statusBadge}
      {Provenance && prov ? <Provenance {...prov} /> : null}
      {trBadge}
      {actions ? <Confirmation context={context} actions={actions} /> : null}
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

function readPageId(entry: unknown): string | undefined {
  const pageId = record(record(entry)?.navigation)?.pageId;
  return typeof pageId === "string" && pageId.trim() ? pageId : undefined;
}

function catalogCollectionPageId(pages: UiComponentContext["pages"], listOperation: string): string | undefined {
  const catalog = (pages ?? []).flatMap((p) => p.page.nodes).find((c) => c.componentId === "page.catalog");
  if (!catalog?.props) return undefined;
  const collections = record(record(catalog.props.catalog)?.collections ?? catalog.props.collections);
  return collections ? readPageId(collections[listOperation]) : undefined;
}

function staticCollectionHref(context: UiComponentContext, listOperation: string): string | undefined {
  const pageId = catalogCollectionPageId(context.pages, listOperation);
  return pageId ? (context.pages?.find((p) => p.pageId === pageId)?.href ?? hashHref(pageId)) : undefined;
}

function useCollectionListHref(
  context: UiComponentContext,
  binding: UiObjectBinding,
  initial?: ReadonlyMap<string, string>,
): string | undefined {
  const op = binding.listOperation;
  const knownHref = staticCollectionHref(context, op) ?? initial?.get(op);
  const [loaded, setLoaded] = useState<{ ops: UiComponentContext["operations"]; op: string; href?: string }>();
  const { operations, invoke, signal: parentSignal, objectRouteAvailable } = context;
  useEffect(() => {
    if (knownHref || objectRouteAvailable === false) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([parentSignal, ctrl.signal]);
    void loadQueryHrefs(operations, invoke, signal, objectRouteAvailable === true)
      .then((hrefs) => {
        const href = hrefs.get(op);
        if (!signal.aborted) setLoaded({ ops: operations, op, ...(href ? { href } : {}) });
      })
      .catch(() => undefined);
    return () => {
      ctrl.abort();
    };
  }, [knownHref, operations, invoke, parentSignal, objectRouteAvailable, op]);
  if (knownHref) return knownHref;
  return loaded?.ops === operations && loaded.op === op ? loaded.href : undefined;
}

function collectionBreadcrumbs(label: string, href: string | undefined, title: string) {
  return [href ? { label, href } : { label }, { label: title }];
}

export function TitleRegion({ context, model, binding, actions, queryHrefs }: RegionBaseProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const metadata = renderHeaderMetadata(context, binding, model, actions);
  const titleControl = HeaderKeyControl({ context, model, binding });
  const listHref = useCollectionListHref(context, binding, queryHrefs);
  const crumbs = collectionBreadcrumbs(binding.collection.label, listHref, model.title);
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
          {...(titleControl ? { titleControl, titleControlBefore: true } : {})}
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

export function CollapsedProperties(props: PropertiesProps): ReactElement {
  const Disclosure = props.context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure label={t("properties")}>
      <PropertiesRegion {...props} />
    </Disclosure>
  );
}

interface BodyRegionProps extends Omit<RegionBaseProps, "actions"> {
  readonly listTitle?: ListTitleProps | undefined;
  readonly onFragment?: (address: FragmentAddress) => void;
  readonly selectedFragment?: FragmentAddress | undefined;
}

function wrapRecordSummary(context: UiComponentContext, content: ReactElement): ReactElement {
  if (context.hasReactComponent?.("ui.record-summary") !== true) return content;
  const RecordSummary = context.component<UiRecordSummaryProps>("ui.record-summary");
  return <RecordSummary>{content}</RecordSummary>;
}

function InspectFragmentButton({
  context,
  item,
  onFragment,
}: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
  readonly onFragment?: ((address: FragmentAddress) => void) | undefined;
}): ReactElement | null {
  if (!onFragment || item.format === "step-list") return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      icon="info"
      aria-label={t("inspect-fragment")}
      onClick={() => {
        onFragment({ field: item.id });
      }}
    />
  );
}

function BodyValue({
  context,
  binding,
  item,
  onFragment,
  selectedFragment,
}: Pick<BodyRegionProps, "context" | "binding" | "onFragment" | "selectedFragment"> & {
  readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
}): ReactElement {
  const activeStep = selectedFragment?.field === item.id ? selectedFragment.step : undefined;
  const onStep = onFragment
    ? (step: string, order: number) => {
        onFragment({ field: item.id, step, order });
      }
    : undefined;
  return (
    <div data-body-item={item.id}>
      <InspectFragmentButton context={context} item={item} onFragment={onFragment} />
      <FormatValue
        context={context}
        format={item.format}
        {...{ value: item.value, sequenceParticipants: item.sequenceParticipants }}
        activeStep={activeStep}
        onStep={onStep}
        title={fieldLabel(item.id, binding.owner, binding.collection.locales)}
        columnLabel={(key) => fieldLabel(key, binding.owner, binding.collection.locales)}
      />
    </div>
  );
}

function buildListLead(
  props: BodyRegionProps,
  valueItems: readonly Extract<UiObjectModel["body"][number], { kind: "value" }>[],
): ReactElement {
  return wrapRecordSummary(
    props.context,
    <div className="flex flex-col gap-3">
      {valueItems.map((item) => (
        <BodyValue key={item.id} {...props} item={item} />
      ))}
    </div>,
  );
}

export function BodyRegion(props: BodyRegionProps): ReactElement {
  const { context, model, listTitle } = props;
  const valueItems = model.body.filter((item) => item.kind === "value");
  const hoist = Boolean(
    listTitle && valueItems.length > 0 && model.body.some((item) => item.kind === "embed" && item.id === "self-embed"),
  );
  const effectiveListTitle = hoist && listTitle ? { ...listTitle, lead: buildListLead(props, valueItems) } : listTitle;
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
          <BodyValue key={item.id} {...props} item={item} />
        ),
      )}
    </section>
  );
  return hoist ? section : wrapRecordSummary(context, section);
}

function RelationLinkAction({
  context,
  open,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={onToggle}>
      {open ? t("hide-relations-editor") : t("manage-relations")}
    </Button>
  );
}

function canManageRelations(context: UiComponentContext, prefix: string): boolean {
  return (
    context.hasReactComponent?.("ui.relations") === true &&
    context.operations.some((op) => op.name === `${prefix}.relation.link` || op.name === `${prefix}.relation.unlink`)
  );
}

const cardSources = (model: UiObjectModel) => fragmentSources(model.fragmentStatements ?? []);
const hasRelationContent = (count: number, editor: ObjectEditActions | undefined, sources: readonly unknown[]) =>
  count > 0 || editor || sources.length > 0;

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
  const [open, setOpen] = useState(false);
  const linkAction = editor ? (
    <RelationLinkAction
      context={context}
      open={open}
      onToggle={() => {
        setOpen((current) => !current);
      }}
    />
  ) : undefined;
  const sources = cardSources(model);
  if (!hasRelationContent(model.relations.length, editor, sources)) return null;
  return (
    <section data-region="relations" className="flex flex-col gap-3">
      {sources.length ? <FragmentEvidence context={context} sources={sources} /> : null}
      <AroundRelations context={context} model={model} linkAction={linkAction} />
      {editor && open ? <EmbeddedRelationsEditor context={context} actions={editor} /> : null}
    </section>
  );
}
