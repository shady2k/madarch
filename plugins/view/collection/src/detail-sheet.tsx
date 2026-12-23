import { enumLabel } from "@madarch/contract-i18n";
import type { MouseEvent, ReactElement, ReactNode } from "react";
import {
  objectHrefForOperation,
  text,
  type UiBadgeProps,
  type UiComponentContext,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { orderedFieldItems, parseTags, recordId, recordTitle, type LoadedDetail } from "./detail-data.ts";
import { t } from "./messages.ts";
import { recordHref } from "./record-navigation.ts";
import type { ResolvedCollection } from "./use-collection.ts";
import { useDetailRecord, type RecordSelection } from "./use-detail-record.ts";

export type { RecordSelection };

function OpenFullLink({
  context,
  target,
  id,
  scroll,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly id?: string;
  readonly scroll?: UiComponentContext["scroll"];
}): ReactElement | null {
  if (!id) return null;
  const fullHref = objectHrefForOperation(context.operations, target.operation, id);
  if (!fullHref) return null;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if ([e.defaultPrevented, e.button !== 0, e.metaKey, e.ctrlKey, e.shiftKey, e.altKey].some(Boolean)) return;
    e.preventDefault();
    location.hash = recordHref(fullHref, scroll);
  };
  return (
    <a href={fullHref} onClick={onClick} className="text-small text-ink underline underline-offset-2">
      {t("open-record")}
    </a>
  );
}

function buildSheetItems(
  context: UiComponentContext,
  target: ResolvedCollection,
  entity: Record<string, unknown>,
  dateFields?: ReadonlySet<string>,
) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return orderedFieldItems(target, entity, dateFields).flatMap<{ id: string; label: string; value: ReactNode }>(
    (item) => {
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
    },
  );
}

interface SheetBodyProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection;
  readonly detail: LoadedDetail;
  readonly dateFields?: ReadonlySet<string>;
}

function SheetHeaderRow({ context, target, selection }: SheetBodyProps): ReactElement {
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
      <OpenFullLink context={context} target={target} scroll={context.scroll} {...(id ? { id } : {})} />
    </div>
  );
}

function DetailSheetBody(p: SheetBodyProps): ReactElement {
  const DefinitionList = p.context.component("ui.definition-list");
  const Relations = p.context.component("view.relations");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SheetHeaderRow {...p} />
      <DefinitionList items={buildSheetItems(p.context, p.target, p.detail.entity, p.dateFields)} />
      <Relations
        outgoingEdges={p.detail.outgoing}
        incomingEdges={p.detail.incoming}
        hideEmpty
        outgoingTitle={t("outgoing-relations")}
        incomingTitle={t("incoming-relations")}
        {...(p.context.props?.presentation ? { presentation: p.context.props.presentation } : {})}
      />
    </div>
  );
}

export function RecordDetailSheet({
  context,
  target,
  selection,
  dateFields,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection | null;
  readonly dateFields?: ReadonlySet<string>;
  readonly onClose: () => void;
}): ReactElement | null {
  const detail = useDetailRecord(context, target, selection);
  if (!selection || !detail) return null;
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const body = { context, target, selection, detail, ...(dateFields ? { dateFields } : {}) };
  const close = (open: boolean) => {
    if (!open) onClose();
  };
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={recordTitle(target, detail.entity, t("details-title"))}
      closeLabel={t("close-details")}
      showCloseLabel
      onOpenChange={close}
    >
      <DetailSheetBody {...body} />
    </Sheet>
  );
}
