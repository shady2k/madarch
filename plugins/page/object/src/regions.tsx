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
import { BackToListAction, EmbeddedRelationsEditor, TitleActions, type ObjectEditActions } from "./edit-actions.tsx";
import type { ListTitleProps } from "./list-title.tsx";
import { EmbedItemView } from "./embed-view.tsx";
import { FormatValue, renderRecordList, safeText } from "./format-value.tsx";
import { HeaderKeyControl, KeyCopyButton } from "./key-copy.tsx";
import {
  CardEvidence,
  fragmentReferences,
  type FragmentAddress,
  type ParsedFragmentReference,
} from "./fragment-inspector.tsx";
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
  const props: UiPageHeaderProps = {
    variant: "entity",
    title: model.title,
    breadcrumbs: <BackToListAction context={context} listHref={listHref} />,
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

function propertyItem(p: PropertiesProps, key: string, value: JsonValue): { item: PropertyItem; technical: boolean } {
  const rule = p.model.schema.fieldRules[key];
  const columnLabel = (name: string) => fieldLabel(name, p.binding.owner, p.binding.collection.locales);
  const base = {
    id: key,
    label: columnLabel(key),
    value: propertyDisplay(p.context, p.binding, key, value, rule?.values, columnLabel),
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
  if (!primary.length && !technical.length) return <></>;
  if (context.hasReactComponent?.("ui.record-summary") === true) {
    const RecordSummary = context.component<UiRecordSummaryProps>("ui.record-summary");
    return (
      <section data-region="properties" className="flex flex-col gap-2">
        <RecordSummary
          title={t("properties")}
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
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return textListItems(parsed as JsonValue);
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

function GroundableTextItem({
  context,
  field,
  label,
  text,
  index,
  selectedFragment,
  onFragment,
}: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly text: string;
  readonly index: number;
  readonly selectedFragment?: FragmentAddress | undefined;
  readonly onFragment: (address: FragmentAddress) => void;
}) {
  const fragmentId = `item-${String(index)}`;
  const active = selectedFragment?.field === field && selectedFragment.fragmentId === fragmentId;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li data-current={active ? "fragment" : undefined}>
      <Button
        variant="ghost"
        size="content"
        selectable
        {...(active ? { "aria-current": "true" as const } : {})}
        onClick={() => {
          if (!hasSelection()) onFragment({ field, fragmentId, order: index + 1, label, text });
        }}
      >
        {text}
      </Button>
    </li>
  );
}

function GroundableTextList(props: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly items: readonly string[];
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
            selectedFragment={props.selectedFragment}
            onFragment={props.onFragment}
          />
        ))}
      </ul>
    </section>
  );
}

function findFirstMention(text: string, mentions: readonly ParsedFragmentReference[], from: number) {
  let best: { index: number; surface: string; ref: ParsedFragmentReference } | undefined;
  for (const ref of mentions) {
    if (!ref.surface) continue;
    const idx = text.indexOf(ref.surface, from);
    if (idx < 0) continue;
    if (!best || idx < best.index || (idx === best.index && ref.surface.length > best.surface.length)) {
      best = { index: idx, surface: ref.surface, ref };
    }
  }
  return best;
}

function renderInlineMentions(
  context: UiComponentContext,
  text: string,
  mentions: readonly ParsedFragmentReference[],
  onInspect: () => void,
): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const nodes: ReactNode[] = [];
  const used = new Set<string>();
  let cursor = 0;
  while (cursor < text.length) {
    const remaining = mentions.filter((m) => m.surface && !used.has(m.href));
    const hit = findFirstMention(text, remaining, cursor);
    if (!hit) break;
    if (hit.index > cursor) nodes.push(text.slice(cursor, hit.index));
    used.add(hit.ref.href);
    nodes.push(
      <Button
        key={`${hit.ref.href}:${String(hit.index)}`}
        variant="link"
        size="content"
        href={hit.ref.href}
        data-mention={hit.ref.entityKind}
        data-target={hit.ref.id}
        title={hit.ref.label}
        className="ep-mention inline p-0 text-inherit underline decoration-dotted underline-offset-[3px]"
        onClick={(ev) => {
          if (ev && typeof ev === "object" && "stopPropagation" in ev && typeof ev.stopPropagation === "function")
            ev.stopPropagation();
          onInspect();
        }}
      >
        {hit.surface}
      </Button>,
    );
    cursor = hit.index + hit.surface.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <p className="m-0 whitespace-pre-wrap text-body text-ink">{nodes}</p>;
}

const matchingMentions = (mentions: readonly ParsedFragmentReference[] | undefined, text: string) =>
  mentions?.filter((m) => m.surface && text.includes(m.surface)) ?? [];

const isMentionClick = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && Boolean(target.closest("a"));

function MentionAwareField(props: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly text: string;
  readonly active: boolean;
  readonly mentions: readonly ParsedFragmentReference[];
  readonly onOpen: () => void;
}) {
  const { context, field, text, active, mentions, onOpen } = props;
  return (
    <div
      data-body-item={field}
      data-groundable-field={field}
      data-current={active ? "fragment" : undefined}
      role="button"
      tabIndex={0}
      aria-current={active ? "true" : undefined}
      className="cursor-pointer rounded-[var(--radius-control)] text-left outline-none focus-visible:ring-2 focus-visible:ring-ink"
      onClick={(ev) => {
        if (!isMentionClick(ev.target)) onOpen();
      }}
      onKeyDown={(ev) => {
        if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          onOpen();
        }
      }}
    >
      {renderInlineMentions(context, text, mentions, onOpen)}
    </div>
  );
}

function GroundableField(props: {
  readonly context: UiComponentContext;
  readonly field: string;
  readonly label: string;
  readonly value: JsonValue;
  readonly mentions?: readonly ParsedFragmentReference[] | undefined;
  readonly selectedFragment?: FragmentAddress | undefined;
  readonly onFragment: (address: FragmentAddress) => void;
  readonly children: ReactElement;
}) {
  const { context, field, label, value, mentions, selectedFragment, onFragment, children } = props;
  const text = typeof value === "string" ? value : safeText(value);
  const active = selectedFragment?.field === field && selectedFragment.fragmentId === field;
  const open = () => {
    if (!hasSelection()) onFragment({ field, fragmentId: field, label, text });
  };
  const inlineMentions = matchingMentions(mentions, text);
  if (inlineMentions.length) {
    return <MentionAwareField {...{ context, field, text, active, mentions: inlineMentions, onOpen: open }} />;
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div data-body-item={field} data-groundable-field={field} data-current={active ? "fragment" : undefined}>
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

function renderBodyContent(
  p: Pick<BodyRegionProps, "context" | "binding" | "onFragment" | "selectedFragment"> & {
    readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
    readonly label: string;
  },
) {
  const { context, binding, item, label, onFragment, selectedFragment } = p;
  return (
    <FormatValue
      context={context}
      format={item.format}
      {...{ value: item.value, sequenceParticipants: item.sequenceParticipants }}
      {...(item.language ? { language: item.language } : {})}
      activeStep={activeStepFor(item.id, selectedFragment)}
      onStep={stepHandler(item.id, label, onFragment)}
      title={label}
      columnLabel={(key) => fieldLabel(key, binding.owner, binding.collection.locales)}
    />
  );
}

function BodyValue(
  p: Pick<BodyRegionProps, "context" | "model" | "binding" | "onFragment" | "selectedFragment"> & {
    readonly item: Extract<UiObjectModel["body"][number], { kind: "value" }>;
  },
): ReactElement {
  const { context, model, binding, item, onFragment, selectedFragment } = p;
  const label = fieldLabel(item.id, binding.owner, binding.collection.locales);
  const kind = blockKindFor(model, item.id);
  const items = kind === "text-list" ? textListItems(item.value) : [];
  if (items.length && canGroundClick(context, onFragment)) {
    return (
      <div data-body-item={item.id}>
        <GroundableTextList {...{ context, field: item.id, label, items, onFragment, selectedFragment }} />
      </div>
    );
  }
  const content = renderBodyContent({ ...p, label });
  if (kind === "field" && canGroundClick(context, onFragment)) {
    const mentions = fragmentReferences(model.fragmentStatements ?? [], { field: item.id, fragmentId: item.id });
    return (
      <GroundableField
        {...{ context, field: item.id, label, value: item.value, mentions, selectedFragment, onFragment }}
      >
        {content}
      </GroundableField>
    );
  }
  return <div data-body-item={item.id}>{content}</div>;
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
  return (
    <section data-region="relations" className="flex flex-col gap-3">
      <AroundRelations context={context} model={model} linkAction={linkAction} showDiagramJump={showDiagramJump} />
      <CardEvidence context={context} model={model} />
      {editor && open ? <EmbeddedRelationsEditor context={context} actions={editor} /> : null}
    </section>
  );
}
