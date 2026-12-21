import { enumLabel } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  text,
  type UiBadgeProps,
  type UiComponentContext,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { recordHref } from "./record-navigation.ts";
import type { ResolvedCollection } from "./use-collection.ts";

export interface RecordSelection {
  readonly row: Record<string, unknown>;
  readonly column: string;
  readonly value: unknown;
}

function recordId(target: ResolvedCollection, row: Record<string, unknown>): string | undefined {
  const raw = row[target.metadata.detail?.idField ?? "id"];
  return typeof raw === "string" && raw ? raw : undefined;
}

function recordTitle(target: ResolvedCollection, row: Record<string, unknown>): string {
  const primary = row[target.metadata.detail?.titleField ?? target.metadata.columns[0] ?? "title"];
  return text(primary ?? row.title ?? row.name) || t("details-title");
}

function useDetailRecord(
  context: UiComponentContext,
  target: ResolvedCollection,
  selection: RecordSelection | null,
): Record<string, unknown> | null {
  const [loaded, setLoaded] = useState<Record<string, unknown> | null>(null);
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
        const body = record(res);
        const entity = detail.entityField ? record(body?.[detail.entityField]) : body;
        if (entity) setLoaded(entity);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [context, target, selection]);
  return loaded ?? selection?.row ?? null;
}

function fieldItems(target: ResolvedCollection, entity: Record<string, unknown>) {
  return Object.entries(entity)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .slice(0, 14)
    .map(([key, value]) => ({
      id: key,
      label: key,
      value: typeof value === "string" ? enumLabel(target.prefix, target.metadata.locales, value) : text(value),
    }));
}

function DetailSheetBody({
  context,
  target,
  selection,
  entity,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly selection: RecordSelection;
  readonly entity: Record<string, unknown>;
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
        {id ? (
          <a
            href={recordHref(hashHref("collection", target.operation, id))}
            className="text-small text-ink underline underline-offset-2"
          >
            {t("open-record")}
          </a>
        ) : null}
      </div>
      <DefinitionList items={fieldItems(target, entity)} />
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
  const entity = useDetailRecord(context, target, selection);
  if (!selection || !entity) return null;
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={recordTitle(target, entity)}
      closeLabel={t("close-details")}
      showCloseLabel
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DetailSheetBody context={context} target={target} selection={selection} entity={entity} />
    </Sheet>
  );
}
