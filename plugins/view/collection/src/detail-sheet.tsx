import { enumLabel } from "@madarch/contract-i18n";
import { useEffect, useState, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { hashHref, text, type UiBadgeProps, type UiComponentContext, type UiSheetProps } from "@madarch/contract-ui";
import {
  extractLoadedDetail,
  orderedFieldItems,
  parseTags,
  recordId,
  recordTitle,
  stashPrefetchedObject,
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
    const detail = selection ? target.metadata.detail : undefined;
    const id = selection ? recordId(target, selection.row) : undefined;
    if (!detail || !id) return;
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort(context.signal.reason);
    };
    if (context.signal.aborted) controller.abort(context.signal.reason);
    else context.signal.addEventListener("abort", onAbort, { once: true });
    void context
      .invoke(detail.operation, { [detail.inputField]: id }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const parsed = extractLoadedDetail(target, res);
        if (parsed) setLoaded(parsed);
      })
      .catch(() => {});
    return () => {
      context.signal.removeEventListener("abort", onAbort);
      controller.abort();
    };
  }, [context, target, selection]);
  if (loaded) return loaded;
  return selection ? { entity: selection.row, outgoing: [], incoming: [] } : null;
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
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if ([e.defaultPrevented, e.button !== 0, e.metaKey, e.ctrlKey, e.shiftKey, e.altKey].some(Boolean)) return;
    e.preventDefault();
    if (response && target.metadata.detail) stashPrefetchedObject(target.metadata.detail.operation, id, response);
    location.hash = recordHref(fullHref);
  };
  return (
    <a href={fullHref} onClick={onClick} className="text-small text-ink underline underline-offset-2">
      {t("open-record")}
    </a>
  );
}

function buildSheetItems(context: UiComponentContext, target: ResolvedCollection, entity: Record<string, unknown>) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return orderedFieldItems(target, entity).flatMap<{ id: string; label: string; value: ReactNode }>((item) => {
    const tags = item.id === "tags" ? parseTags(item.raw) : undefined;
    if (tags === undefined) return [{ id: item.id, label: item.label, value: item.value }];
    if (!tags.length) return [];
    const value = (
      <div className="flex min-w-0 max-w-full flex-wrap gap-1" data-testid="sheet-tags">
        {tags.map((tag) => (
          <Badge key={tag} variant="outline" wrap>
            {tag}
          </Badge>
        ))}
      </div>
    );
    return [{ id: item.id, label: item.label, value }];
  });
}

interface SheetBodyProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection;
  readonly detail: LoadedDetail;
}

function SheetHeaderRow({ context, target, selection, detail }: SheetBodyProps): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const id = recordId(target, selection.row);
  const selectedText =
    typeof selection.value === "string"
      ? enumLabel(target.prefix, target.metadata.locales, selection.value)
      : text(selection.value);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-meta text-muted">{t("selected-field")}:</span>
        <Badge variant="arch" wrap>
          {selectedText || selection.column}
        </Badge>
      </div>
      <OpenFullLink
        target={target}
        {...(id ? { id } : {})}
        {...(detail.response ? { response: detail.response } : {})}
      />
    </div>
  );
}

function DetailSheetBody(p: SheetBodyProps): ReactElement {
  const DefinitionList = p.context.component("ui.definition-list");
  const Relations = p.context.component("view.relations");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SheetHeaderRow {...p} />
      <DefinitionList items={buildSheetItems(p.context, p.target, p.detail.entity)} />
      <Relations
        outgoingEdges={p.detail.outgoing}
        incomingEdges={p.detail.incoming}
        hideEmpty
        outgoingTitle={t("outgoing-relations")}
        incomingTitle={t("incoming-relations")}
      />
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
