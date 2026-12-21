import { enumLabel } from "@madarch/contract-i18n";
import { useEffect, useState, type MouseEvent, type ReactElement } from "react";
import { hashHref, text, type UiBadgeProps, type UiComponentContext, type UiSheetProps } from "@madarch/contract-ui";
import {
  extractLoadedDetail,
  orderedFieldItems,
  recordId,
  recordTitle,
  stashPrefetchedObject,
  type DetailRelation,
  type LoadedDetail,
} from "./detail-data.ts";
import { t } from "./messages.ts";
import { recordHref } from "./record-navigation.ts";
import type { ResolvedCollection } from "./use-collection.ts";

export interface RecordSelection {
  readonly row: Record<string, unknown>;
  readonly column: string;
  readonly value: unknown;
}

function useDetailRecord(
  context: UiComponentContext,
  target: ResolvedCollection,
  selection: RecordSelection | null,
): LoadedDetail | null {
  const [loaded, setLoaded] = useState<LoadedDetail | null>(null);
  useEffect(() => {
    setLoaded(null);
    if (!selection) return;
    const detail = target.metadata.detail;
    const id = recordId(target, selection.row);
    if (!detail || !id) return;
    let active = true;
    void context
      .invoke(detail.operation, { [detail.inputField]: id }, context.signal)
      .then((res) => {
        if (!active) return;
        const parsed = extractLoadedDetail(target, res);
        if (parsed) setLoaded(parsed);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [context, target, selection]);
  if (loaded) return loaded;
  return selection ? { entity: selection.row, outgoing: [], incoming: [] } : null;
}

function RelationList({
  context,
  title,
  items,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly items: readonly DetailRelation[];
}): ReactElement | null {
  if (!items.length) return null;
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Card
      title={title}
      content={
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
          {items.map((edge) => (
            <li key={edge.id} className="flex flex-wrap items-center gap-2">
              <Badge>{edge.relationType}</Badge>
              <span className="break-all text-ink">{edge.targetId}</span>
              {edge.note ? <span className="text-muted">{`— ${edge.note}`}</span> : null}
            </li>
          ))}
        </ul>
      }
    />
  );
}

function isModifiedClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
  );
}

function OpenFullLink({
  target,
  id,
  response,
}: {
  readonly target: ResolvedCollection;
  readonly id?: string;
  readonly response?: Record<string, unknown>;
}): ReactElement | null {
  if (!id) return null;
  const fullHref = hashHref("collection", target.operation, id);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isModifiedClick(event)) return;
    event.preventDefault();
    if (response && target.metadata.detail) stashPrefetchedObject(target.metadata.detail.operation, id, response);
    location.hash = recordHref(fullHref);
  };
  return (
    <a href={fullHref} onClick={onClick} className="text-small text-ink underline underline-offset-2">
      {t("open-record")}
    </a>
  );
}

function DetailSheetBody({
  context,
  target,
  selection,
  detail,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection;
  readonly detail: LoadedDetail;
}): ReactElement {
  const DefinitionList = context.component("ui.definition-list");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const id = recordId(target, selection.row);
  const selectedText =
    typeof selection.value === "string"
      ? enumLabel(target.prefix, target.metadata.locales, selection.value)
      : text(selection.value);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-meta text-muted">{t("selected-field")}:</span>
          <Badge variant="arch">{selectedText || selection.column}</Badge>
        </div>
        <OpenFullLink
          target={target}
          {...(id ? { id } : {})}
          {...(detail.response ? { response: detail.response } : {})}
        />
      </div>
      <DefinitionList items={orderedFieldItems(target, detail.entity)} />
      <RelationList context={context} title={t("outgoing-relations")} items={detail.outgoing} />
      <RelationList context={context} title={t("incoming-relations")} items={detail.incoming} />
    </div>
  );
}

export function RecordDetailSheet({
  context,
  target,
  selection,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection | null;
  readonly onClose: () => void;
}): ReactElement | null {
  const detail = useDetailRecord(context, target, selection);
  if (!selection || !detail) return null;
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={recordTitle(target, detail.entity, t("details-title"))}
      closeLabel={t("close-details")}
      showCloseLabel
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DetailSheetBody context={context} target={target} selection={selection} detail={detail} />
    </Sheet>
  );
}
