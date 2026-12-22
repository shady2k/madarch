import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { RELATION_LABELS } from "./metadata.ts";
import { entryHref, openEntryLabel, type CatalogArea, type CatalogEntry } from "./model.ts";

function FieldsList({ fields }: { readonly fields: CatalogEntry["fields"] }): ReactElement {
  if (!fields.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-fields")}</p>;
  return (
    <div className="flex flex-col">
      {fields.map((field) => (
        <div
          key={field.name}
          className="grid grid-cols-2 gap-2.5 border-b border-[var(--border-subtle)] py-2 [overflow-wrap:anywhere]"
        >
          <span className="text-[var(--fs-body)] text-ink">{field.label}</span>
          <span className="text-[var(--fs-small)] text-secondary">{field.kind}</span>
        </div>
      ))}
    </div>
  );
}

type RelationsProps = { readonly context: UiComponentContext; readonly relations: readonly string[] };
function RelationsBadges({ context, relations }: RelationsProps): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  if (!relations.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-relations")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {relations.map((rel) => (
        <Badge key={rel} variant="outline">
          {RELATION_LABELS.get(rel)?.() ?? rel}
        </Badge>
      ))}
    </div>
  );
}

const DETAIL_H3 = "mt-5 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]";
function DetailBody({ context, entry }: { readonly context: UiComponentContext; readonly entry: CatalogEntry }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <section className="cat-preview min-w-0">
      <p className="m-0 text-[var(--fs-body)] text-secondary">{entry.about}</p>
      <div className="mt-3">
        <Button href={entryHref(entry)} className="shrink-0">
          {openEntryLabel(entry)}
        </Button>
      </div>
      <h3 className={`mb-1.5 ${DETAIL_H3}`}>{t("fields")}</h3>
      <FieldsList fields={entry.fields} />
      <h3 className={`mb-2 ${DETAIL_H3}`}>{t("relations")}</h3>
      <RelationsBadges context={context} relations={entry.relations} />
    </section>
  );
}

type DetailProps = {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry | undefined;
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
};
export function CatalogDetailSheet({ context, entry, onClose, onCloseAutoFocus }: DetailProps): ReactElement {
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const handleChange = (open: boolean) => {
    if (!open) onClose();
  };
  const props = {
    open: Boolean(entry),
    side: "right" as const,
    variant: "detail" as const,
    title: entry?.label ?? t("title"),
    closeLabel: t("close"),
    showCloseLabel: true,
    className:
      "sheet-overlay-subtle sm:!w-[min(420px,_92vw)] [&_h2]:!text-[21px] [&_h2]:[font-family:var(--font-serif)]",
    onCloseAutoFocus,
    onOpenChange: handleChange,
  };
  return <Sheet {...props}>{entry ? <DetailBody context={context} entry={entry} /> : null}</Sheet>;
}

const AREA_BASE = "grid min-h-[35px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1.5 text-left";
const AREA_ON = `${AREA_BASE} bg-[var(--surface-active)] font-medium text-ink`;
const AREA_OFF = `${AREA_BASE} text-secondary`;
const LIST_OPEN = "m-0 grid list-none gap-0.5 p-0 min-[741px]:grid-cols-2 min-[741px]:gap-x-4 min-[1180px]:grid-cols-3";
const LIST_CLOSED = "m-0 hidden list-none gap-0.5 p-0";

type RowProps = {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
  readonly onSelect: (id: string) => void;
};
function AreaRow(p: RowProps): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <li>
      <Button
        variant="ghost"
        size="content"
        aria-pressed={p.active}
        onClick={() => {
          p.onSelect(p.id);
        }}
        className={p.active ? AREA_ON : AREA_OFF}
      >
        <span className="min-w-0 truncate text-left">{p.label}</span>
        <span className="shrink-0 text-right tabular-nums text-[var(--fs-small)] text-secondary">
          {String(p.count)}
        </span>
      </Button>
    </li>
  );
}

type MenuProps = {
  readonly context: UiComponentContext;
  readonly areas: readonly CatalogArea[];
  readonly allCount: number;
  readonly selectedArea: string;
  readonly open: boolean;
  readonly onSelect: (areaId: string) => void;
};
export function AreaMenu(p: MenuProps): ReactElement {
  const Card = p.context.component("ui.card");
  const rows = [
    { id: "", label: t("all-areas"), count: p.allCount },
    ...p.areas.map((a) => ({ id: a.id, label: a.label, count: a.items.length })),
  ];
  const list = (
    <ul className={p.open ? LIST_OPEN : LIST_CLOSED} aria-label={t("areas-label")} data-testid="catalog-area-menu">
      {rows.map((r) => (
        <AreaRow
          key={r.id || "all"}
          context={p.context}
          id={r.id}
          label={r.label}
          count={r.count}
          active={p.selectedArea === r.id}
          onSelect={p.onSelect}
        />
      ))}
    </ul>
  );
  return <Card variant="ruled" className={p.open ? "mb-3" : "hidden"} content={list} />;
}
