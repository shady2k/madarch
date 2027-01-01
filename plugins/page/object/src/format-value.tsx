import type { ReactElement, ReactNode } from "react";
import {
  targetHref,
  type JsonValue,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiRenderOptions,
  type UiObjectModel,
  type UiInlineMention,
  type UiDefinitionListProps,
  type UiDiagramFrameProps,
  type UiStackProps,
  type UiTableLayoutProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { readableRelationTarget } from "./relations.ts";

type FormatValueValue = object | string | number | boolean | bigint | symbol | null | undefined;

function isPlainObject(value: FormatValueValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function safeText(value: JsonValue, columnLabel?: (key: string) => string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "—";
  if (Array.isArray(value)) return value.map((v: JsonValue) => safeText(v, columnLabel)).join(", ");
  const entries = Object.entries(value)
    .filter(([, v]) => v !== null && v !== "")
    .map(([k, v]) => `${columnLabel ? columnLabel(k) : k}: ${safeText(v, columnLabel)}`);
  return entries.length ? entries.join(" · ") : "—";
}

const inlineMentionProps = (
  mentions?: readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
) => ({
  ...(mentions?.length ? { mentions } : {}),
  ...(mentions?.length && onMentionClick ? { onMentionClick } : {}),
});

const canUseReadingContent = (context: UiComponentContext, format: string, hasMentions: boolean): boolean =>
  !hasMentions &&
  context.rendererFormats?.has(format) !== false &&
  Boolean(context.hasReactComponent?.("ui.reading-content"));

const activationProps = (onActivate?: UiRenderOptions["onActivate"], activeFragmentId?: string) => ({
  ...(onActivate ? { onActivate } : {}),
  ...(activeFragmentId !== undefined ? { activeFragmentId } : {}),
});

function renderReading(
  context: UiComponentContext,
  format: string,
  source: string,
  mentions?: readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
  onActivate?: UiRenderOptions["onActivate"],
  activeFragmentId?: string,
): ReactElement {
  const act = activationProps(onActivate, activeFragmentId);
  if (canUseReadingContent(context, format, Boolean(mentions?.length))) {
    const ReadingContent = context.component("ui.reading-content");
    return <ReadingContent source={source} format={format} {...act} />;
  }
  if (context.hasReactComponent?.("ui.inline-content")) {
    const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
    return (
      <InlineContent
        source={source}
        size="body"
        as="p"
        className="m-0 whitespace-pre-wrap text-ink"
        {...inlineMentionProps(mentions, onMentionClick)}
        {...act}
      />
    );
  }
  return <p className="m-0 whitespace-pre-wrap text-body text-ink">{source}</p>;
}

function renderMarkdown(
  context: UiComponentContext,
  format: string,
  source: string,
  title: string | undefined,
  titleAction?: ReactNode,
  mentions?: readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
  onActivate?: UiRenderOptions["onActivate"],
  activeFragmentId?: string,
): ReactElement {
  return withSectionTitle(
    context,
    renderReading(context, format, source, mentions, onMentionClick, onActivate, activeFragmentId),
    title,
    titleAction,
  );
}

function withSectionTitle(
  context: UiComponentContext,
  reading: ReactElement,
  title: string | undefined,
  titleAction?: ReactNode,
): ReactElement {
  if (!title || (context.hasReactComponent && !context.hasReactComponent("ui.page-header"))) return reading;
  const PageHeader = context.component("ui.page-header");
  const Stack = context.hasReactComponent?.("ui.stack") ? context.component<UiStackProps>("ui.stack") : undefined;
  if (Stack)
    return (
      <Stack gap={1.5}>
        <PageHeader variant="section" title={title} actions={titleAction} />
        {reading}
      </Stack>
    );
  return (
    <section className="flex flex-col gap-1.5">
      <PageHeader variant="section" title={title} actions={titleAction} />
      {reading}
    </section>
  );
}

function checkComponent(
  context: UiComponentContext,
  id: string,
  strict: boolean | undefined,
  onMissing?: (reason: string) => void,
): boolean {
  if (!strict || !context.hasReactComponent || context.hasReactComponent(id)) return true;
  onMissing?.(`missing:${id}`);
  return false;
}

function parseJsonArray(source: string): readonly Record<string, FormatValueValue>[] | undefined {
  try {
    const parsed = JSON.parse(source) as FormatValueValue;
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter(
      (item): item is Record<string, FormatValueValue> =>
        item !== null && typeof item === "object" && !Array.isArray(item),
    );
  } catch {
    return undefined;
  }
}

function stringField(row: Record<string, FormatValueValue>, key: string): string {
  const val = row[key];
  return typeof val === "string" ? val : "";
}

function escapeMdText(value: string): string {
  return value.replaceAll("\n", " ").trim();
}

interface ParticipantEntry {
  readonly id: string;
  readonly label: string;
  readonly targetRef?: string;
  readonly note?: string;
}

interface ResolvedTarget {
  readonly href: string;
  readonly badge?: string;
  readonly entityLabel?: string;
}

function collectionForKind(context: UiComponentContext, entityKind: string) {
  return context.operations.find((op) => op.entityKind === entityKind && op.collection)?.collection;
}

function resolveTarget(context: UiComponentContext, targetRef: string | undefined): ResolvedTarget | undefined {
  const ref = targetRef ? readableRelationTarget(context.operations, targetRef) : undefined;
  if (!ref) return undefined;
  const collection = collectionForKind(context, ref.entityKind);
  const entityLabel = collection?.label;
  const badge = collection?.idPrefix ?? entityLabel;
  return {
    href: targetHref({ kind: "object", ref }),
    ...(badge ? { badge } : {}),
    ...(entityLabel ? { entityLabel } : {}),
  };
}

function parseParticipantRows(source: JsonValue | undefined): readonly Record<string, FormatValueValue>[] {
  if (typeof source === "string") return parseJsonArray(source) ?? [];
  if (!Array.isArray(source)) return [];
  return source.filter(
    (item): item is Record<string, FormatValueValue> =>
      item !== null && typeof item === "object" && !Array.isArray(item),
  );
}

function participantIndex(source: JsonValue | undefined): ReadonlyMap<string, ParticipantEntry> {
  const map = new Map<string, ParticipantEntry>();
  for (const row of parseParticipantRows(source)) {
    const id = stringField(row, "id");
    const label = stringField(row, "label");
    if (!id || !label) continue;
    const targetRef = stringField(row, "targetRef");
    const note = stringField(row, "note");
    map.set(id, {
      id,
      label,
      ...(targetRef ? { targetRef } : {}),
      ...(note ? { note } : {}),
    });
  }
  return map;
}

function renderTargetAnchor(context: UiComponentContext, href: string, label: string): ReactElement {
  if (context.hasReactComponent?.("ui.button") === false) {
    return <span className="text-ink">{label}</span>;
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button variant="link" size="content" href={href}>
      {label}
    </Button>
  );
}

function renderTargetBadge(context: UiComponentContext, badge: string | undefined, show: boolean): ReactElement | null {
  if (!show || !badge || context.hasReactComponent?.("ui.badge") === false) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="outline">{badge}</Badge>;
}

function TargetLink({
  context,
  label,
  targetRef,
  showBadge = false,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly targetRef?: string | undefined;
  readonly showBadge?: boolean;
}): ReactElement {
  const target = resolveTarget(context, targetRef);
  if (!target) return <span className="text-ink">{label}</span>;
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      {renderTargetBadge(context, target.badge, showBadge)}
      {renderTargetAnchor(context, target.href, label)}
    </span>
  );
}

function formatLabelListMarkdown(source: string): string | undefined {
  const rows = parseJsonArray(source);
  if (!rows?.length) return undefined;
  const lines = rows.flatMap((row) => {
    const label = escapeMdText(stringField(row, "label"));
    if (!label) return [];
    const note = escapeMdText(stringField(row, "note"));
    return [note ? `- **${label}** — ${note}` : `- ${label}`];
  });
  return lines.length ? lines.join("\n") : undefined;
}

function stepOrder(row: Record<string, FormatValueValue>): number {
  return typeof row["order"] === "number" ? row["order"] : 0;
}

function participantName(id: string, participants: ReadonlyMap<string, ParticipantEntry>): string {
  return id ? (participants.get(id)?.label ?? id) : "";
}

function stepActorsLabel(
  row: Record<string, FormatValueValue>,
  participants: ReadonlyMap<string, ParticipantEntry>,
): string | undefined {
  const parts = [
    participantName(stringField(row, "from"), participants),
    participantName(stringField(row, "to"), participants),
  ].filter(Boolean);
  return parts.length ? parts.join(" → ") : undefined;
}

function formatStepLine(
  row: Record<string, FormatValueValue>,
  index: number,
  participants: ReadonlyMap<string, ParticipantEntry>,
): string[] {
  const label = escapeMdText(stringField(row, "label"));
  if (!label) return [];
  const note = escapeMdText(stringField(row, "note"));
  const actors = stepActorsLabel(row, participants);
  const head = actors ? `${actors}: ${label}` : label;
  return [`${String(index + 1)}. ${head}${note ? ` — ${note}` : ""}`];
}

function formatStepListMarkdown(
  source: string,
  participants: ReadonlyMap<string, ParticipantEntry>,
): string | undefined {
  const rows = parseJsonArray(source);
  if (!rows?.length) return undefined;
  const sorted = [...rows].sort((a, b) => stepOrder(a) - stepOrder(b));
  const lines = sorted.flatMap((row, idx) => formatStepLine(row, idx, participants));
  return lines.length ? lines.join("\n") : undefined;
}

function LabelListView({
  context,
  rows,
}: {
  readonly context: UiComponentContext;
  readonly rows: readonly Record<string, FormatValueValue>[];
}): ReactElement {
  return (
    <ul className="record-labels m-0 flex list-none flex-col gap-1.5 p-0" data-slot="record-labels">
      {rows.map((row, index) => {
        const id = stringField(row, "id");
        const label = stringField(row, "label");
        if (!label) return null;
        const note = stringField(row, "note");
        const targetRef = stringField(row, "targetRef");
        return (
          <li key={id || index} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-small">
            <TargetLink context={context} label={label} targetRef={targetRef || undefined} showBadge />
            {note ? <span className="text-muted">— {note}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function hasAnyTargetRef(rows: readonly Record<string, FormatValueValue>[]): boolean {
  return rows.some((row) => Boolean(stringField(row, "targetRef")));
}

function canRenderInteractiveLabels(
  context: UiComponentContext,
  rows: readonly Record<string, FormatValueValue>[],
): boolean {
  return hasAnyTargetRef(rows) || context.hasReactComponent?.("ui.button") === true;
}

function renderStructuredList(
  context: UiComponentContext,
  format: string,
  rows: readonly Record<string, FormatValueValue>[],
  title: string | undefined,
  onStep: ((id: string, order: number, text?: string) => void) | undefined,
  activeStep: string | undefined,
  titleAction: ReactNode,
  participants: ReadonlyMap<string, ParticipantEntry>,
  stepMentions?: (stepId: string) => readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
): ReactElement | undefined {
  if (format === "step-list" && onStep) {
    const view = (
      <SelectableSteps
        context={context}
        rows={rows}
        participants={participants}
        onStep={onStep}
        activeStep={activeStep}
        stepMentions={stepMentions}
        onMentionClick={onMentionClick}
      />
    );
    return withSectionTitle(context, view, title);
  }
  if (format === "label-list" && canRenderInteractiveLabels(context, rows)) {
    return withSectionTitle(context, <LabelListView context={context} rows={rows} />, title, titleAction);
  }
  return undefined;
}

function renderListValue(
  context: UiComponentContext,
  format: string,
  source: string,
  title: string | undefined,
  onStep?: (id: string, order: number, text?: string) => void,
  activeStep?: string,
  titleAction?: ReactNode,
  participants: ReadonlyMap<string, ParticipantEntry> = new Map(),
  stepMentions?: (stepId: string) => readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
): ReactElement {
  const rows = parseJsonArray(source);
  const structured = rows?.length
    ? renderStructuredList(
        context,
        format,
        rows,
        title,
        onStep,
        activeStep,
        titleAction,
        participants,
        stepMentions,
        onMentionClick,
      )
    : undefined;
  if (structured) return structured;
  const md = format === "label-list" ? formatLabelListMarkdown(source) : formatStepListMarkdown(source, participants);
  return renderMarkdown(context, "markdown", md ?? source, title, titleAction);
}

const EMBEDDED_FORMATS = ["mermaid", "archify", "likec4", "sequence"] as const;
type EmbeddedFormat = (typeof EMBEDDED_FORMATS)[number];

function isEmbeddedFormat(format: string): format is EmbeddedFormat {
  return EMBEDDED_FORMATS.some((candidate) => candidate === format);
}

function renderEmbeddedValue(
  context: UiComponentContext,
  format: EmbeddedFormat,
  source: string,
  title: string | undefined,
  strict: boolean | undefined,
  onMissingComponent?: (reason: string) => void,
  titleAction?: ReactNode,
): ReactElement {
  const componentId = format === "sequence" ? "ui.sequence-view" : "ui.diagram-frame";
  if (!checkComponent(context, componentId, strict, onMissingComponent)) {
    return withSectionTitle(context, <p className="m-0 text-small text-muted">{source}</p>, title, titleAction);
  }
  const Comp = context.component(componentId);
  const hasSectionHeader =
    Boolean(title) && (!context.hasReactComponent || context.hasReactComponent("ui.page-header"));
  const frame =
    format !== "sequence" ? (
      <Comp title={title ?? t("body")} hideTitle={hasSectionHeader} format={format} source={source} />
    ) : (
      <Comp source={source} />
    );
  return withSectionTitle(context, frame, title, titleAction);
}

function sequenceList(
  context: UiComponentContext,
  list: ReactElement,
  participants: JsonValue | undefined,
  steps: string,
) {
  if (participants === undefined || !context.hasReactComponent?.("ui.sequence-view")) return list;
  const Sequence = context.component("ui.sequence-view");
  return (
    <Sequence participants={participants} steps={steps}>
      {list}
    </Sequence>
  );
}

function recordCell(value: FormatValueValue, columnLabel?: (key: string) => string): string {
  if (typeof value === "boolean") return t(value ? "record-yes" : "record-no");
  if (Array.isArray(value))
    return (value as FormatValueValue[])
      .map((v) => recordCell(v, columnLabel))
      .filter(Boolean)
      .join(", ");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (isPlainObject(value)) {
    return Object.entries(value)
      .map(([key, val]) => [key, recordCell(val, columnLabel)] as const)
      .filter(([, text]) => text !== "")
      .map(([key, text]) => `${columnLabel ? columnLabel(key) : key}: ${text}`)
      .join(" · ");
  }
  return "";
}
function recordRows(value: JsonValue, columnLabel?: (key: string) => string): Record<string, string>[] {
  const rows: readonly FormatValueValue[] = Array.isArray(value) ? value : isPlainObject(value) ? [value] : [];
  return rows.flatMap((row) =>
    isPlainObject(row)
      ? [Object.fromEntries(Object.entries(row).map(([key, val]) => [key, recordCell(val, columnLabel)]))]
      : [],
  );
}
function relatedHref(value: string, object: RecordLinks | undefined, qualified: boolean): string | undefined {
  if (!object || !value) return undefined;
  if (value === object.title && !qualified) return targetHref({ kind: "object", ref: object.ref });
  const matches = object.relations.filter(
    ({ label }) => label && (qualified ? value.startsWith(`${label}.`) : value === label),
  );
  const refs = new Map(matches.map(({ target }) => [JSON.stringify(target), target]));
  const ref = refs.size === 1 ? refs.values().next().value : undefined;
  return ref ? targetHref({ kind: "object", ref }) : undefined;
}

function recordReferenceHref(value: string, object: RecordLinks | undefined, key: string | undefined) {
  if (!object || !key) return undefined;
  return relatedHref(
    value,
    {
      ...object,
      relations: object.relations.filter((relation) => relation.key === key && relation.direction === "out"),
    },
    true,
  );
}

function linkedRecordCells(
  cells: Record<string, string>,
  object: RecordLinks | undefined,
  references?: Readonly<Record<string, string>>,
) {
  return Object.fromEntries(
    Object.entries(cells).map(([id, value]) => {
      const relation = references?.[id];
      const href = recordReferenceHref(value, object, relation);
      return [
        id,
        href ? (
          <a href={href} className="underline">
            {value}
          </a>
        ) : (
          value
        ),
      ];
    }),
  );
}

type RecordLinks = Pick<UiObjectModel, "relations" | "ref" | "title">;

function renderRecordTable(
  context: UiComponentContext,
  rows: readonly Record<string, string>[],
  options: {
    readonly title: string | undefined;
    readonly columnLabel: ((key: string) => string) | undefined;
    readonly titleAction: ReactNode;
    readonly object: RecordLinks | undefined;
    readonly references: Readonly<Record<string, string>> | undefined;
  },
) {
  const { title, columnLabel, titleAction, object, references } = options;
  const Table = context.component<UiTableLayoutProps>("ui.table");
  const ids = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return withSectionTitle(
    context,
    <Table
      layout={{
        responsive: "scroll",
        columns: ids.map((id) => ({ id, label: columnLabel?.(id) ?? id, cellClass: "px-3 py-2 align-top" })),
        rows: rows.map((cells, index) => ({ id: String(index), cells: linkedRecordCells(cells, object, references) })),
      }}
    />,
    title,
    titleAction,
  );
}

export function renderRecordList(
  context: UiComponentContext,
  value: JsonValue,
  title?: string,
  columnLabel?: (key: string) => string,
  titleAction?: ReactNode,
  object?: RecordLinks,
  references?: Readonly<Record<string, string>>,
): ReactElement {
  const rows = recordRows(value, columnLabel);
  if (Array.isArray(value) && context.hasReactComponent?.("ui.table") === true) {
    return renderRecordTable(context, rows, { title, columnLabel, titleAction, object, references });
  }
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  const Stack = context.hasReactComponent?.("ui.stack") ? context.component<UiStackProps>("ui.stack") : undefined;
  const body = rows.map((row, index) => (
    <DefinitionList
      key={index}
      variant="compact"
      items={Object.entries(row)
        .filter(([, val]) => val !== "")
        .map(([key, val]) => ({ id: key, label: columnLabel?.(key) ?? key, value: val }))}
    />
  ));
  const content = Stack ? <Stack gap={1.5}>{body}</Stack> : <div className="flex flex-col gap-1.5">{body}</div>;
  return withSectionTitle(context, content, title, titleAction);
}

const isRecordValue = (value: JsonValue): boolean =>
  isPlainObject(value) || (Array.isArray(value) && value.length > 0 && value.every(isPlainObject));

const isRecordList = (format: string, value: JsonValue, context: UiComponentContext) =>
  context.hasReactComponent?.("ui.definition-list") === true &&
  (format === "record-list" || (format !== "label-list" && format !== "step-list" && isRecordValue(value)));

interface FormatValueProps {
  readonly recordReferences?: Readonly<Record<string, string>> | undefined;
  readonly context: UiComponentContext;
  readonly format: string;
  readonly value: JsonValue;
  readonly title?: string;
  readonly titleAction?: ReactNode;
  readonly language?: string | undefined;
  readonly strict?: boolean;
  readonly onStep?: ((id: string, order: number, text?: string) => void) | undefined;
  readonly activeStep?: string | undefined;
  readonly columnLabel?: (key: string) => string;
  readonly sequenceParticipants?: JsonValue | undefined;
  readonly mentions?: readonly UiInlineMention[] | undefined;
  readonly onMentionClick?: ((mention: UiInlineMention) => void) | undefined;
  readonly stepMentions?: ((stepId: string) => readonly UiInlineMention[]) | undefined;
  readonly onActivate?: UiRenderOptions["onActivate"];
  readonly activeFragmentId?: string | undefined;
  readonly object?: RecordLinks | undefined;
  readonly onMissingComponent?: (reason: string) => void;
}

function renderCodeValue(
  context: UiComponentContext,
  source: string,
  title: string | undefined,
  language: string | undefined,
  strict: boolean | undefined,
  onMissingComponent?: (reason: string) => void,
): ReactElement {
  if (
    !checkComponent(context, "ui.code-frame", strict, onMissingComponent) ||
    context.hasReactComponent?.("ui.code-frame") === false
  ) {
    return withSectionTitle(context, renderReading(context, "plain", source), title);
  }
  const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
  return (
    <CodeFrame code={source} title={title ?? t("body")} copy={source} lineNumbers {...(language ? { language } : {})} />
  );
}

function renderErdFrame(p: FormatValueProps, source: string): ReactElement {
  if (!source.startsWith("{")) return renderEmbeddedValue(p.context, "mermaid", source, p.title, p.strict);
  const Frame = p.context.component<UiDiagramFrameProps>("ui.diagram-frame");
  const engines = [
    { id: "mermaid", label: "Mermaid", format: "mermaid-erd", source },
    { id: "archify", label: "Archify", format: "archify-erd", source },
  ];
  const doc = JSON.parse(source) as { entities?: { id: string; label: string }[] };
  const links = new Map(doc.entities?.map(({ id, label }) => [id, relatedHref(label, p.object, false)]));
  const hasSectionHeader =
    Boolean(p.title) && (!p.context.hasReactComponent || p.context.hasReactComponent("ui.page-header"));
  return withSectionTitle(
    p.context,
    <Frame
      hideTitle={hasSectionHeader}
      title={p.title ?? t("body")}
      format="mermaid-erd"
      source={source}
      engines={engines}
      onActivate={({ type, id }) => {
        const href = links.get(id);
        if (type === "node" && href) window.location.assign(href);
      }}
    />,
    p.title,
    p.titleAction,
  );
}

export function FormatValue(p: FormatValueProps): ReactElement {
  const { context, format, value, title, titleAction, language, strict, onMissingComponent, columnLabel } = p;
  if (isRecordList(format, value, context))
    return renderRecordList(context, value, title, columnLabel, titleAction, p.object, p.recordReferences);
  const source = typeof value === "string" ? value : safeText(value, columnLabel);
  if (format === "erd") return renderErdFrame(p, source);
  if (format === "code") return renderCodeValue(context, source, title, language, strict, onMissingComponent);
  if (isEmbeddedFormat(format)) {
    return renderEmbeddedValue(context, format, source, title, strict, onMissingComponent, titleAction);
  }
  if (format === "label-list" || format === "step-list") return renderSequenceListValue({ ...p, source });
  return renderMarkdown(
    context,
    format,
    source,
    title,
    titleAction,
    p.mentions,
    p.onMentionClick,
    p.onActivate,
    p.activeFragmentId,
  );
}

function stepText(row: Record<string, FormatValueValue>): string {
  const label = stringField(row, "label");
  const note = stringField(row, "note");
  return note ? `${label} — ${note}` : label;
}

function renderSequenceListValue(p: {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly source: string;
  readonly title?: string | undefined;
  readonly onStep?: ((id: string, order: number, text?: string) => void) | undefined;
  readonly activeStep?: string | undefined;
  readonly titleAction?: ReactNode;
  readonly sequenceParticipants?: JsonValue | undefined;
  readonly stepMentions?: ((stepId: string) => readonly UiInlineMention[]) | undefined;
  readonly onMentionClick?: ((mention: UiInlineMention) => void) | undefined;
}): ReactElement {
  const hasTabs = p.sequenceParticipants !== undefined && p.context.hasReactComponent?.("ui.sequence-view") === true;
  const participants = participantIndex(p.sequenceParticipants);
  const list = renderListValue(
    p.context,
    p.format,
    p.source,
    hasTabs ? undefined : p.title,
    p.onStep,
    p.activeStep,
    p.titleAction,
    participants,
    p.stepMentions,
    p.onMentionClick,
  );
  return sequenceList(p.context, list, p.sequenceParticipants, p.source);
}

function hasTextSelection(): boolean {
  return typeof window !== "undefined" && Boolean(window.getSelection()?.toString());
}

function ActorRefLink({
  context,
  id,
  participants,
}: {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly participants: ReadonlyMap<string, ParticipantEntry>;
}): ReactElement {
  const entry = participants.get(id);
  const targetRef = entry?.targetRef;
  return (
    <TargetLink context={context} label={entry?.label ?? id} targetRef={targetRef} showBadge={Boolean(targetRef)} />
  );
}

function StepActors({
  context,
  fromId,
  toId,
  participants,
}: {
  readonly context: UiComponentContext;
  readonly fromId: string;
  readonly toId: string;
  readonly participants: ReadonlyMap<string, ParticipantEntry>;
}): ReactElement | null {
  if (!fromId && !toId) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      {fromId ? <ActorRefLink context={context} id={fromId} participants={participants} /> : null}
      {fromId && toId ? <span aria-hidden="true">→</span> : null}
      {toId ? <ActorRefLink context={context} id={toId} participants={participants} /> : null}
    </span>
  );
}

function isActorTarget(
  targetRef: string,
  fromId: string,
  toId: string,
  participants: ReadonlyMap<string, ParticipantEntry>,
): boolean {
  if (!targetRef) return false;
  return participants.get(fromId)?.targetRef === targetRef || participants.get(toId)?.targetRef === targetRef;
}

function extraStepTarget(
  context: UiComponentContext,
  row: Record<string, FormatValueValue>,
  fromId: string,
  toId: string,
  participants: ReadonlyMap<string, ParticipantEntry>,
): { readonly ref: string; readonly target: ResolvedTarget } | undefined {
  const targetRef = stringField(row, "targetRef");
  if (!targetRef || isActorTarget(targetRef, fromId, toId, participants)) return undefined;
  const target = resolveTarget(context, targetRef);
  return target ? { ref: targetRef, target } : undefined;
}

function StepMeta({
  context,
  row,
  participants,
}: {
  readonly context: UiComponentContext;
  readonly row: Record<string, FormatValueValue>;
  readonly participants: ReadonlyMap<string, ParticipantEntry>;
}): ReactElement | null {
  const fromId = stringField(row, "from");
  const toId = stringField(row, "to");
  const extra = extraStepTarget(context, row, fromId, toId, participants);
  if (!fromId && !toId && !extra) return null;
  return (
    <div className="record-step-meta flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-small text-muted">
      <StepActors context={context} fromId={fromId} toId={toId} participants={participants} />
      {extra ? (
        <TargetLink
          context={context}
          label={extra.target.entityLabel ?? extra.ref}
          targetRef={extra.ref}
          showBadge={Boolean(extra.target.badge && extra.target.badge !== extra.target.entityLabel)}
        />
      ) : null}
    </div>
  );
}

interface StepRowProps {
  readonly context: UiComponentContext;
  readonly row: Record<string, FormatValueValue>;
  readonly participants: ReadonlyMap<string, ParticipantEntry>;
  readonly id: string;
  readonly order: number;
  readonly text: string;
  readonly active: boolean;
  readonly mentions?: readonly UiInlineMention[] | undefined;
  readonly onMentionClick?: ((mention: UiInlineMention) => void) | undefined;
  readonly onStep: (id: string, order: number, text?: string) => void;
}

const isAnchorClick = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && Boolean(target.closest("a"));

function renderStepContent(
  context: UiComponentContext,
  text: string,
  mentions?: readonly UiInlineMention[],
  onMentionClick?: (mention: UiInlineMention) => void,
): ReactNode {
  if (mentions?.length && context.hasReactComponent?.("ui.inline-content")) {
    const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
    return (
      <InlineContent source={text} mentions={mentions} {...(onMentionClick ? { onMentionClick } : {})} as="span" />
    );
  }
  return text;
}

function MentionStepItem({
  active,
  inner,
  meta,
  onSelect,
}: {
  readonly active: boolean;
  readonly inner: ReactNode;
  readonly meta: ReactNode;
  readonly onSelect: () => void;
}): ReactElement {
  return (
    <li data-current={active ? "step" : undefined}>
      <div
        role="button"
        tabIndex={0}
        className="record-step-row cursor-pointer"
        aria-current={active ? "step" : undefined}
        onClick={(ev) => {
          if (!isAnchorClick(ev.target) && !hasTextSelection()) onSelect();
        }}
        onKeyDown={(ev) => {
          if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
            ev.preventDefault();
            onSelect();
          }
        }}
      >
        {inner}
      </div>
      {meta}
    </li>
  );
}

function stepRowInner({ context, order, text, mentions, onMentionClick }: StepRowProps) {
  return (
    <>
      <span className="record-step-number" aria-hidden="true">
        {String(order)}.
      </span>
      <span className="record-step-text">{renderStepContent(context, text, mentions, onMentionClick)}</span>
    </>
  );
}

function staticStepRow(inner: ReactNode, meta: ReactNode) {
  return (
    <li>
      <div className="record-step-row">{inner}</div>
      {meta}
    </li>
  );
}

function StepRow(p: StepRowProps): ReactElement {
  const { context, row, participants, id, order, text, active, mentions, onStep } = p;
  const inner = stepRowInner(p);
  const meta = <StepMeta context={context} row={row} participants={participants} />;
  if (!id) return staticStepRow(inner, meta);
  if (mentions?.length) {
    return (
      <MentionStepItem
        active={active}
        inner={inner}
        meta={meta}
        onSelect={() => {
          onStep(id, order, text);
        }}
      />
    );
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li data-current={active ? "step" : undefined}>
      <Button
        variant="ghost"
        size="content"
        selectable
        className="record-step-row"
        {...(active ? { "aria-current": "step" as const } : {})}
        onClick={() => {
          if (!hasTextSelection()) onStep(id, order, text);
        }}
      >
        {inner}
      </Button>
      {meta}
    </li>
  );
}

function SelectableSteps(p: {
  readonly context: UiComponentContext;
  readonly rows: readonly Record<string, FormatValueValue>[];
  readonly participants: ReadonlyMap<string, ParticipantEntry>;
  readonly onStep: (id: string, order: number, text?: string) => void;
  readonly activeStep?: string | undefined;
  readonly stepMentions?: ((stepId: string) => readonly UiInlineMention[]) | undefined;
  readonly onMentionClick?: ((mention: UiInlineMention) => void) | undefined;
}): ReactElement {
  const sorted = [...p.rows].sort((a, b) => stepOrder(a) - stepOrder(b));
  return (
    <ol data-slot="record-steps">
      {sorted.map((row, index) => {
        const id = stringField(row, "id");
        const onMentionClick = id
          ? () => {
              p.onStep(id, index + 1, stepText(row));
            }
          : p.onMentionClick;
        return (
          <StepRow
            key={id || index}
            context={p.context}
            row={row}
            participants={p.participants}
            id={id}
            order={index + 1}
            text={stepText(row)}
            active={Boolean(id && id === p.activeStep)}
            mentions={id ? p.stepMentions?.(id) : undefined}
            onMentionClick={onMentionClick}
            onStep={p.onStep}
          />
        );
      })}
    </ol>
  );
}
