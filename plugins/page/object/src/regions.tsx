import { z } from "zod";
import { Fragment, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { declaredValueLabel, lookupLabel } from "@madarch/contract-i18n";
import {
  catalogTypeLocation,
  hashHref,
  loadQueryHrefs,
  provenanceProps,
  supportsCollectionAction,
  targetHref,
  readProvenance,
  resolveCardReference,
  resolveSourceReferences,
  record,
  jsonObject,
  type JsonObject,
  type JsonValue,
  type UiBreadcrumbProps,
  type UiBodyItem,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiInlineContentProps,
  type UiInlineMention,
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
import { returnHref } from "./return-href.ts";
import type { ListTitleProps } from "./list-title.tsx";
import { EmbedItemView } from "./embed-view.tsx";
import { FormatValue, renderRecordList, safeText } from "./format-value.tsx";
import { headerKeyProperty, HeaderKeyControl, KeyCopyButton } from "./key-copy.tsx";
import {
  CardEvidence,
  findFragmentStatement,
  InlineQuotedStatements,
  quoteAttribution,
  RecordEvidence,
  recordQuoteSource,
  fragmentReferences,
  type FragmentAddress,
  type ParsedFragmentReference,
} from "./fragment-inspector.tsx";
import { Confirmation } from "./confirmation.tsx";
import { StatusControl } from "./status-control.tsx";
import { fieldLabel, t } from "./messages.ts";
import { bodyItemShownInTitle } from "./model.ts";
import { readableRelationTarget } from "./relations.ts";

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
  const label = statusBadgeLabel({ context, model, binding });
  if (!label) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="outline">{label}</Badge>;
}

function statusBadgeLabel({ context, model, binding }: RegionBaseProps): string | undefined {
  if (context.hasReactComponent?.("ui.badge") === false) return undefined;
  return statusValue(model, binding)?.label;
}

function nonEmptyStr(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function hrefForTarget(operations: UiComponentContext["operations"], id: string | undefined): string | undefined {
  const ref = id ? readableRelationTarget(operations, id) : undefined;
  return ref ? targetHref({ kind: "object", ref }) : undefined;
}

type ProvenanceSource = { readonly label: string; readonly href?: string; readonly quote?: true };

function withSourceLink(label: string, href: string | undefined) {
  return { label, ...(href ? { href } : {}) };
}

function sourceFromStatement(
  operations: UiComponentContext["operations"],
  statements: readonly JsonObject[],
  rawSource: string,
): ProvenanceSource | undefined {
  const row = findFragmentStatement(statements, rawSource);
  const quote = recordQuoteSource(row);
  if (quote) {
    const label = quoteAttribution(quote) ?? t("source-quote-plain");
    return { ...withSourceLink(label, hrefForTarget(operations, quote.targetId)), quote: true };
  }
  const statement = jsonObject(row?.statement);
  const name = nonEmptyStr(statement?.title) ?? nonEmptyStr(statement?.name);
  return name ? withSourceLink(name, hrefForTarget(operations, rawSource)) : undefined;
}

function sourceFromRelation(relations: UiObjectModel["relations"], rawSource: string): ProvenanceSource | undefined {
  const rel = relations.find((r) => r.target.id === rawSource);
  if (!rel) return undefined;
  const href = targetHref({ kind: "object", ref: rel.target });
  if (rel.target.entityKind === "quote") return { label: t("source-quote-plain"), href };
  const trimmed = rel.label.trim();
  return trimmed && trimmed !== rawSource ? { label: trimmed, href } : undefined;
}

function resolveStatementSource(
  operations: UiComponentContext["operations"],
  model: UiObjectModel,
  rawSource: string,
): ProvenanceSource | undefined {
  if (!rawSource) return undefined;
  return (
    sourceFromStatement(operations, model.fragmentStatements ?? [], rawSource) ??
    sourceFromRelation(model.relations, rawSource)
  );
}

function computeProvenanceDisplay(
  rawProps: NonNullable<ReturnType<typeof provenanceProps>>,
  resolved: ProvenanceSource | undefined,
  isRawStatement: boolean,
  repoHref: string | undefined,
) {
  const displayProps = resolved
    ? { ...rawProps, source: resolved.label }
    : isRawStatement
      ? { ...rawProps, source: "" }
      : rawProps;
  const sourceHref = resolved?.href ?? (isRawStatement ? undefined : repoHref);
  return { displayProps, sourceHref };
}

function useProvenanceLinks(context: UiComponentContext, lookupSource: string, commit: string) {
  const [links, setLinks] = useState<Awaited<ReturnType<typeof resolveSourceReferences>>>();
  useEffect(() => {
    if (!lookupSource && !commit) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void resolveSourceReferences(context, lookupSource, commit, signal).then((result) => {
      if (!signal.aborted) setLinks(result);
    });
    return () => {
      controller.abort();
    };
  }, [context, lookupSource, commit]);
  return links;
}

function provenanceParts(
  resolved: ProvenanceSource | undefined,
  isRawStatement: boolean,
  commit: string,
  verifiedAt: string | undefined,
) {
  return resolved && (resolved.quote || (isRawStatement && !commit && !verifiedAt)) ? [resolved] : undefined;
}

function useObjectProvenance(context: UiComponentContext, entity: JsonObject, model: UiObjectModel) {
  const { source, commit } = readProvenance([entity]);
  const isRawStatement = /^statement-[0-9a-f-]{8,}$/i.test(source);
  const resolved = resolveStatementSource(context.operations, model, source);
  const lookupSource = resolved || isRawStatement ? "" : source;
  const links = useProvenanceLinks(context, lookupSource, commit);
  return { resolved, isRawStatement, commit, links };
}

function ObjectProvenance({
  context,
  entity,
  model,
}: {
  readonly context: UiComponentContext;
  readonly entity: JsonObject;
  readonly model: UiObjectModel;
}): ReactElement | null {
  const { resolved, isRawStatement, commit, links } = useObjectProvenance(context, entity, model);
  const rawProps = provenanceProps(entity);
  if (!rawProps || !Object.values(rawProps).some(Boolean)) return null;
  const parts = provenanceParts(resolved, isRawStatement, commit, rawProps.verifiedAt);
  const Provenance = context.component("ui.provenance-badge");
  if (parts) return <Provenance parts={parts} />;
  const { displayProps, sourceHref } = computeProvenanceDisplay(
    rawProps,
    resolved,
    isRawStatement,
    links?.repository?.href,
  );
  return <Provenance {...displayProps} sourceHref={sourceHref} commitHref={links?.revision?.href} />;
}

function metadataContent(
  context: UiComponentContext,
  binding: UiObjectBinding,
  model: UiObjectModel,
  actions?: ObjectEditActions,
): ReactNode {
  const trBadge = renderTranslationBadge(context, actions);
  const statusBadge = actions?.canEditObject ? (
    <StatusControl context={context} actions={actions} fallback={renderStatusBadge(context, model, binding)} />
  ) : (
    renderStatusBadge(context, model, binding)
  );
  return (
    <>
      {statusBadge}
      {actions && !recordQuoteSource(model.recordSources) ? (
        <ObjectProvenance key={model.ref.id} context={context} entity={actions.loaded.rawEntity} model={model} />
      ) : null}
      {trBadge}
      {actions ? <Confirmation context={context} actions={actions} /> : null}
    </>
  );
}

function entityTypeCrumb({ context, binding, model }: RegionBaseProps): UiBreadcrumbProps["items"][number] | undefined {
  const label = lookupLabel(`entity.${binding.owner}`, binding.collection.locales, "title") ?? model.schema.typeTitle;
  if (!label) return undefined;
  const location = catalogTypeLocation(context.pages, binding.listOperation);
  return { label, ...(location ? { href: location.typeHref } : {}) };
}

function renderHeaderMetadata(
  context: UiComponentContext,
  binding: UiObjectBinding,
  model: UiObjectModel,
  actions?: ObjectEditActions,
  trailing?: ReactNode,
): ReactNode {
  const content = (
    <>
      {metadataContent(context, binding, model, actions)}
      {trailing}
    </>
  );
  if (!context.hasReactComponent?.("ui.metadata-line")) return content;
  const MetadataLine = context.component<UiMetadataLineProps>("ui.metadata-line");
  return <MetadataLine className="w-full">{content}</MetadataLine>;
}

function readPageId(entry: object | undefined): string | undefined {
  const pageId = record(record(entry)?.navigation)?.pageId;
  return typeof pageId === "string" && pageId.trim() ? pageId : undefined;
}

function catalogCollectionPageId(pages: UiComponentContext["pages"], listOperation: string): string | undefined {
  const catalog = (pages ?? []).flatMap((p) => p.page.nodes).find((c) => c.componentId === "page.catalog");
  if (!catalog?.props) return undefined;
  const collections = record(record(catalog.props.catalog)?.collections ?? catalog.props.collections);
  return collections ? readPageId(record(collections[listOperation])) : undefined;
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

export function TitleRegion({
  context,
  model,
  binding,
  actions,
  queryHrefs,
  trailing,
}: RegionBaseProps & { readonly trailing?: ReactNode }): ReactElement {
  const metadata = renderHeaderMetadata(context, binding, model, actions, trailing);
  const titleControl = HeaderKeyControl({ context, model, binding });
  const listHref = useCollectionListHref(context, binding, queryHrefs);
  const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
  const typeCrumb = entityTypeCrumb({ context, model, binding });
  const backCrumb = { label: t("back-to-list"), href: returnHref(context, listHref), icon: "arrow-left" };
  const props: UiPageHeaderProps = {
    variant: "entity",
    title: model.title,
    breadcrumbs: (
      <Breadcrumb items={typeCrumb ? [backCrumb, typeCrumb] : [backCrumb]} linkLast={Boolean(typeCrumb?.href)} />
    ),
    actions: <TitleActions context={context} {...(actions ? { actions } : {})} />,
    ...(metadata ? { metadata } : {}),
    ...(titleControl ? { titleControl, titleControlBefore: true } : {}),
  };
  const Header = context.hasReactComponent?.("ui.record-header")
    ? context.component<UiRecordHeaderProps>("ui.record-header")
    : context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div data-region="title" className="border-b border-line pb-3">
      <Header {...props} />
    </div>
  );
}

type PropertyItem = { id: string; label: string; value: ReactNode; type?: string };
type PropertiesProps = RegionBaseProps & {
  readonly excludedFields?: ReadonlySet<string>;
  readonly hasEntityHeader?: boolean;
};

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

const isObjectRecord = (value: JsonValue): boolean =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isRecordListValue = (value: JsonValue): boolean =>
  isObjectRecord(value) || (Array.isArray(value) && value.length > 0 && value.every(isObjectRecord));

const isEnumProperty = (
  binding: PropertiesProps["binding"],
  key: string,
  value: JsonValue,
  values: readonly string[] | undefined,
): value is string =>
  typeof value === "string" &&
  value !== "" &&
  Boolean(binding.collection.enumFields?.includes(key) || values?.includes(value));

function propertyDisplay(
  context: UiComponentContext,
  binding: PropertiesProps["binding"],
  key: string,
  value: JsonValue,
  values: readonly string[] | undefined,
  columnLabel: (name: string) => string,
): ReactNode {
  if (isEnumProperty(binding, key, value, values)) {
    return declaredValueLabel(binding.owner, binding.collection.locales, value);
  }
  if (isRecordListValue(value) && context.hasReactComponent?.("ui.definition-list") === true) {
    return renderRecordList(context, value, undefined, columnLabel);
  }
  return safeText(value, columnLabel);
}

function SourceFileValue({
  context,
  source,
  paths,
}: {
  readonly context: UiComponentContext;
  readonly source: string;
  readonly paths: readonly string[];
}): ReactElement {
  const resolved = useSourceFileLinks(context, source, paths);
  const Link = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {paths.map((path, index) => {
        const href = resolved[index];
        return (
          <Fragment key={index}>
            {index ? ", " : null}
            {href ? (
              <Link
                href={href}
                variant="link"
                size="content"
                className="max-w-full whitespace-normal break-all text-left"
              >
                {path}
              </Link>
            ) : (
              path
            )}
          </Fragment>
        );
      })}
    </>
  );
}

function useSourceFileLinks(context: UiComponentContext, source: string, paths: readonly string[]) {
  const key = JSON.stringify(paths);
  const [resolved, setResolved] = useState<readonly (string | undefined)[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void resolveSourceFiles(context, source, JSON.parse(key) as string[], signal).then((hrefs) => {
      if (!signal.aborted) setResolved(hrefs);
    });
    return () => {
      controller.abort();
    };
  }, [context, source, key]);
  return resolved;
}

async function resolveSourceFiles(
  context: UiComponentContext,
  source: string,
  paths: readonly string[],
  signal: AbortSignal,
) {
  const repository = await resolveCardReference(context, "repository", { name: source });
  if (!repository || signal.aborted) return [];
  return Promise.all(
    paths.map(async (path) => (await resolveCardReference(context, "file", { path, ownerId: repository.id }))?.href),
  );
}

function renderSourceFileProperty(p: PropertiesProps, mode: "single" | "comma-list" | undefined, value: JsonValue) {
  if (!mode || typeof value !== "string" || !value.trim() || !p.actions) return undefined;
  const { source } = readProvenance([p.actions.loaded.rawEntity]);
  if (!source) return undefined;
  const paths =
    mode === "comma-list"
      ? value
          .split(",")
          .map((path) => path.trim())
          .filter(Boolean)
      : [value];
  return <SourceFileValue key={JSON.stringify([source, paths])} context={p.context} source={source} paths={paths} />;
}

function propertyItem(p: PropertiesProps, key: string, value: JsonValue): { item: PropertyItem; technical: boolean } {
  const rule = p.model.schema.fieldRules[key];
  const columnLabel = (name: string) => fieldLabel(name, p.binding.owner, p.binding.collection.locales);
  const base = {
    id: key,
    label: columnLabel(key),
    value:
      renderSourceFileProperty(p, rule?.sourceFile, value) ??
      propertyDisplay(p.context, p.binding, key, value, rule?.values, columnLabel),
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

function excludedPropertyFields(p: PropertiesProps): ReadonlySet<string> {
  const fields = new Set(p.excludedFields);
  const headerKey = headerKeyProperty(p.model)?.field;
  if (headerKey) fields.add(headerKey);
  if (p.hasEntityHeader && statusBadgeLabel(p)) fields.add("status");
  return fields;
}

function propertyItems(p: PropertiesProps) {
  const primary: PropertyItem[] = [];
  const technical: PropertyItem[] = [];
  const excluded = excludedPropertyFields(p);
  for (const [key, value] of Object.entries(p.model.properties)) {
    if (excluded.has(key)) continue;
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
  if (!primary.length && !technical.length) return <></>;
  if (context.hasReactComponent?.("ui.record-summary") === true) {
    const RecordSummary = context.component<UiRecordSummaryProps>("ui.record-summary");
    return (
      <section data-region="properties" className="flex flex-col gap-2">
        <RecordSummary
          title={t("properties")}
          variant="rows"
          items={summaryItems(primary)}
          technicalItems={summaryItems(technical)}
          technicalLabel={t("technical-properties")}
          technicalDefaultOpen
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
          <Disclosure label={t("technical-properties")} defaultOpen>
            <DefinitionList items={technical} />
          </Disclosure>
        </div>
      ) : null}
    </section>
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

const textListArray = z.array(
  z
    .union([
      z.string(),
      z.object({ text: z.string().optional().catch(undefined), label: z.string().optional().catch(undefined) }),
    ])
    .nullable()
    .catch(null),
);

function parsedTextListItem(item: z.infer<typeof textListArray>[number]): string[] {
  const text = typeof item === "string" ? item : (item?.text ?? item?.label ?? "");
  return text.trim() ? [text] : [];
}

function textListItems(value: JsonValue): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      if (typeof entry === "string") return entry.trim() ? [entry] : [];
      const row = record(entry);
      const text = typeof row?.text === "string" ? row.text : typeof row?.label === "string" ? row.label : "";
      return text.trim() ? [text] : [];
    });
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = textListArray.safeParse(JSON.parse(value));
      if (parsed.success) return parsed.data.flatMap(parsedTextListItem);
    } catch {
      return value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  return [];
}

const hasSelection = () => typeof window !== "undefined" && Boolean(window.getSelection()?.toString());

const toUiMentions = (refs: readonly ParsedFragmentReference[]): UiInlineMention[] =>
  refs.flatMap((r) =>
    r.surface
      ? [
          {
            id: r.id,
            entityKind: r.entityKind,
            href: r.href,
            label: r.label,
            surface: r.surface,
            ...(r.occurrence !== undefined ? { occurrence: r.occurrence } : {}),
          },
        ]
      : [],
  );

const isAnchorClick = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && Boolean(target.closest("a"));

function MentionDiv({
  active,
  open,
  className,
  attrs,
  children,
}: {
  readonly active: boolean;
  readonly open: () => void;
  readonly className: string;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      {...attrs}
      role="button"
      tabIndex={0}
      aria-current={active ? "true" : undefined}
      className={className}
      onClick={(ev) => {
        if (!isAnchorClick(ev.target)) open();
      }}
      onKeyDown={(ev) => {
        if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          open();
        }
      }}
    >
      {children}
    </div>
  );
}

function renderTextItemBody(
  context: UiComponentContext,
  text: string,
  mentions: readonly UiInlineMention[],
  open: () => void,
): ReactNode {
  if (mentions.length && context.hasReactComponent?.("ui.inline-content")) {
    return context.component<UiInlineContentProps>("ui.inline-content")({
      source: text,
      mentions,
      onMentionClick: open,
      as: "span",
    });
  }
  return text;
}

function GroundableTextItem(p: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly text: string;
  readonly index: number;
  readonly mentions: readonly UiInlineMention[];
  readonly selectedFragment?: FragmentAddress | undefined;
  readonly onFragment: (address: FragmentAddress) => void;
}) {
  const fragmentId = `item-${String(p.index)}`;
  const active = p.selectedFragment?.field === p.field && p.selectedFragment.fragmentId === fragmentId;
  const open = () => {
    if (!hasSelection()) p.onFragment({ field: p.field, fragmentId, order: p.index + 1, label: p.label, text: p.text });
  };
  const body = renderTextItemBody(p.context, p.text, p.mentions, open);
  if (p.mentions.length) {
    return (
      <li data-current={active ? "fragment" : undefined}>
        <MentionDiv active={active} open={open} className="cursor-pointer">
          {body}
        </MentionDiv>
      </li>
    );
  }
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <li data-current={active ? "fragment" : undefined}>
      <Button
        variant="ghost"
        size="content"
        selectable
        {...(active ? { "aria-current": "true" as const } : {})}
        onClick={open}
      >
        {body}
      </Button>
    </li>
  );
}

function GroundableTextList(props: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly items: readonly string[];
  readonly statements: readonly JsonObject[];
  readonly onFragment: (address: FragmentAddress) => void;
  readonly selectedFragment?: FragmentAddress | undefined;
}): ReactElement {
  const Header = props.context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <section className="flex flex-col gap-1.5" data-groundable-list={props.field}>
      <Header variant="section" title={props.label} />
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {props.items.map((text, index) => (
          <GroundableTextItem
            key={`item-${String(index)}`}
            context={props.context}
            field={props.field}
            label={props.label}
            text={text}
            index={index}
            mentions={toUiMentions(
              fragmentReferences(props.statements, { field: props.field, fragmentId: `item-${String(index)}` }),
            )}
            selectedFragment={props.selectedFragment}
            onFragment={props.onFragment}
          />
        ))}
      </ul>
    </section>
  );
}

type GroundableFieldProps = {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly value: JsonValue;
  readonly hasMentions: boolean;
  readonly selectedFragment?: FragmentAddress | undefined;
  readonly onFragment: (address: FragmentAddress) => void;
  readonly children: ReactNode;
};

function GroundableField(p: GroundableFieldProps) {
  const { context, field, label, value, hasMentions, selectedFragment, onFragment, children } = p;
  const text = typeof value === "string" ? value : safeText(value);
  const active = selectedFragment?.field === field && selectedFragment.fragmentId === field;
  const open = () => {
    if (!hasSelection()) onFragment({ field, fragmentId: field, label, text });
  };
  const attrs = {
    "data-body-item": field,
    "data-groundable-field": field,
    "data-current": active ? "fragment" : undefined,
  };
  if (hasMentions) {
    return (
      <MentionDiv
        active={active}
        open={open}
        className="cursor-pointer rounded-[var(--radius-control)] text-left outline-none focus-visible:ring-2 focus-visible:ring-ink"
        attrs={attrs}
      >
        {children}
      </MentionDiv>
    );
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div {...attrs}>
      <Button
        variant="ghost"
        size="content"
        selectable
        {...(active ? { "aria-current": "true" as const } : {})}
        onClick={open}
      >
        {children}
      </Button>
    </div>
  );
}

function canGroundClick(
  context: UiComponentContext,
  onFragment?: (address: FragmentAddress) => void,
): onFragment is (address: FragmentAddress) => void {
  return Boolean(onFragment && context.hasReactComponent?.("ui.button") !== false);
}

const stepHandler = (id: string, label: string, onFragment?: (address: FragmentAddress) => void) =>
  onFragment
    ? (step: string, order: number, text?: string) => {
        onFragment({ field: id, step, fragmentId: step, order, label, ...(text ? { text } : {}) });
      }
    : undefined;

const activeStepFor = (field: string, sel?: FragmentAddress) =>
  sel?.field === field ? (sel.fragmentId ?? sel.step) : undefined;

const blockKindFor = (model: UiObjectModel, id: string) => {
  const schema = model.schema as UiObjectModel["schema"] | undefined;
  return schema?.grounding?.blocks.find((b) => b.field === id)?.kind;
};

const TEXT_GROUND_FORMATS = new Set(["markdown", "plain", "text"]);

const hasReadingMarkdown = (context: UiComponentContext, format: string, hasMentions: boolean): boolean =>
  format === "markdown" &&
  !hasMentions &&
  context.rendererFormats?.has(format) !== false &&
  Boolean(context.hasReactComponent?.("ui.reading-content"));

const canSentenceGround = (
  context: UiComponentContext,
  format: string,
  hasMentions: boolean,
  onFragment?: (address: FragmentAddress) => void,
): onFragment is (address: FragmentAddress) => void =>
  Boolean(
    onFragment &&
    TEXT_GROUND_FORMATS.has(format) &&
    (hasReadingMarkdown(context, format, hasMentions) || context.hasReactComponent?.("ui.inline-content")),
  );

const fragmentActivator = (
  field: string,
  label: string,
  sentenceGround: boolean | undefined,
  onFragment?: (address: FragmentAddress) => void,
) =>
  sentenceGround && onFragment
    ? (hit: { readonly type: string; readonly id: string; readonly text?: string }) => {
        if (hit.type === "fragment")
          onFragment({ field, fragmentId: hit.id, label, ...(hit.text ? { text: hit.text } : {}) });
      }
    : undefined;

const mentionClickFor = (
  item: Extract<UiObjectModel["body"][number], { kind: "value" }>,
  label: string,
  onFragment?: (address: FragmentAddress) => void,
) =>
  onFragment
    ? () => {
        onFragment({
          field: item.id,
          fragmentId: item.id,
          label,
          text: typeof item.value === "string" ? item.value : safeText(item.value),
        });
      }
    : undefined;

function renderBodyContent(
  p: Pick<BodyRegionProps, "context" | "model" | "binding" | "onFragment" | "selectedFragment"> & {
    readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
    readonly label: string;
    readonly mentions?: readonly UiInlineMention[];
    readonly sentenceGround?: boolean;
  },
) {
  const { context, model, binding, item, label, mentions, onFragment, selectedFragment, sentenceGround } = p;
  const statements = model.fragmentStatements ?? [];
  const activeFragmentId =
    sentenceGround && selectedFragment?.field === item.id ? selectedFragment.fragmentId : undefined;
  return (
    <FormatValue
      context={context}
      object={model}
      format={item.format}
      recordReferences={model.schema.fieldRules[item.id]?.recordReferences}
      {...{ value: item.value, sequenceParticipants: item.sequenceParticipants }}
      {...(item.language ? { language: item.language } : {})}
      activeStep={activeStepFor(item.id, selectedFragment)}
      onStep={stepHandler(item.id, label, onFragment)}
      mentions={mentions}
      onMentionClick={mentionClickFor(item, label, onFragment)}
      stepMentions={(stepId) => toUiMentions(fragmentReferences(statements, { field: item.id, fragmentId: stepId }))}
      onActivate={fragmentActivator(item.id, label, sentenceGround, onFragment)}
      activeFragmentId={activeFragmentId}
      title={label}
      columnLabel={(key) => fieldLabel(key, binding.owner, binding.collection.locales)}
    />
  );
}

function renderGroundableField(
  p: Pick<BodyRegionProps, "context" | "model" | "binding" | "onFragment" | "selectedFragment"> & {
    readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
    readonly label: string;
    readonly mentions: readonly UiInlineMention[];
  },
): ReactElement {
  const { context, item, label, mentions, onFragment, selectedFragment } = p;
  const sentenceGround = canSentenceGround(context, item.format, mentions.length > 0, onFragment);
  const content = renderBodyContent({ ...p, sentenceGround });
  if (sentenceGround) {
    return (
      <div data-body-item={item.id} data-groundable-field={item.id}>
        {content}
      </div>
    );
  }
  if (canGroundClick(context, onFragment)) {
    return (
      <GroundableField
        {...{
          context,
          field: item.id,
          label,
          value: item.value,
          hasMentions: mentions.length > 0,
          selectedFragment,
          onFragment,
        }}
      >
        {content}
      </GroundableField>
    );
  }
  return <div data-body-item={item.id}>{content}</div>;
}

function BodyValue(
  p: Pick<BodyRegionProps, "context" | "model" | "binding" | "onFragment" | "selectedFragment"> & {
    readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
  },
): ReactElement {
  const { context, model, binding, item, onFragment, selectedFragment } = p;
  const label = fieldLabel(item.id, binding.owner, binding.collection.locales);
  const kind = blockKindFor(model, item.id);
  const statements = model.fragmentStatements ?? [];
  const items = kind === "text-list" ? textListItems(item.value) : [];
  if (items.length && canGroundClick(context, onFragment)) {
    return (
      <div data-body-item={item.id}>
        <GroundableTextList {...{ context, field: item.id, label, items, statements, onFragment, selectedFragment }} />
      </div>
    );
  }
  if (kind === "field") {
    if (bodyItemShownInTitle(item) && canGroundClick(context, onFragment)) {
      return (
        <GroundableField
          context={context}
          field={item.id}
          label={label}
          value={item.value}
          hasMentions={false}
          selectedFragment={selectedFragment}
          onFragment={onFragment}
        >
          {t("fragment-evidence-title")}
        </GroundableField>
      );
    }
    const mentions = toUiMentions(fragmentReferences(statements, { field: item.id, fragmentId: item.id }));
    return renderGroundableField({ ...p, label, mentions });
  }
  return <div data-body-item={item.id}>{renderBodyContent({ ...p, label })}</div>;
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

function displayedFieldFragments(items: readonly Extract<UiBodyItem, { kind: "value" }>[]): readonly FragmentAddress[] {
  return items.flatMap((item) =>
    typeof item.value === "string" ? [{ field: item.id, fragmentId: item.id, text: item.value }] : [],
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
      <RecordEvidence context={context} row={model.recordSources} />
      <InlineQuotedStatements
        context={context}
        rows={model.fragmentStatements ?? []}
        displayedFields={displayedFieldFragments(valueItems)}
      />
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

function canManageRelations(
  context: UiComponentContext,
  { listOperation, owner, collection }: UiObjectBinding,
): boolean {
  return (
    context.hasReactComponent?.("ui.relations") === true &&
    (["relation.link", "relation.unlink"] as const).some((action) =>
      supportsCollectionAction(context.operations, listOperation, owner, collection.actions, action),
    )
  );
}

export function RelationsRegion({
  context,
  model,
  actions,
  showDiagramJump = true,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly showDiagramJump?: boolean;
  readonly actions?: ObjectEditActions;
}): ReactElement | null {
  const editor = actions && canManageRelations(context, actions.loaded.binding) ? actions : undefined;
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
  return (
    <section data-region="relations" className="flex flex-col gap-3">
      <AroundRelations context={context} model={model} linkAction={linkAction} showDiagramJump={showDiagramJump} />
      <CardEvidence context={context} model={model} />
      {editor && open ? <EmbeddedRelationsEditor context={context} actions={editor} /> : null}
    </section>
  );
}
