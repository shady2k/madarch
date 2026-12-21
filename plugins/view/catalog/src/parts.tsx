import type { ReactElement } from "react";
import { hashHref, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { FIELD_LABELS, RELATION_LABELS } from "./metadata.ts";
import type { CatalogArea, CatalogEntry } from "./model.ts";

function FieldsList({ fields }: { readonly fields: CatalogEntry["fields"] }): ReactElement {
  if (!fields.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-fields")}</p>;
  return (
    <div className="flex flex-col">
      {fields.map((field) => (
        <div
          key={field.name}
          className="grid grid-cols-2 gap-2.5 border-b border-[var(--border-subtle)] py-2 [overflow-wrap:anywhere]"
        >
          <span className="text-[var(--fs-body)] text-ink">{FIELD_LABELS.get(field.name)?.() ?? field.name}</span>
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

type DetailProps = { readonly context: UiComponentContext; readonly entry: CatalogEntry; readonly onBack: () => void };
export function CatalogDetail({ context, entry, onBack }: DetailProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const isGlossary = entry.prefix === "glossary-term";
  const href = isGlossary ? hashHref("glossary") : hashHref("collection", entry.listOp);
  return (
    <section className="cat-preview min-w-0 min-[901px]:sticky min-[901px]:top-3 min-[901px]:border-l min-[901px]:border-line min-[901px]:pl-[22px]">
      <div className="mb-3 min-[901px]:hidden">
        <Button variant="ghost" size="sm" onClick={onBack}>
          {t("back")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h2 className="m-0 text-[21px] font-semibold leading-[1.25] text-ink [font-family:var(--font-serif)]">
          {entry.label}
        </h2>
        <Button href={href} className="shrink-0">
          {isGlossary ? t("open-glossary") : t("open-records")}
        </Button>
      </div>
      <p className="mb-0 mt-2.5 text-[var(--fs-body)] text-secondary">{entry.about}</p>
      <h3 className="mb-1.5 mt-5 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("fields")}
      </h3>
      <FieldsList fields={entry.fields} />
      <h3 className="mb-2 mt-5 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("relations")}
      </h3>
      <RelationsBadges context={context} relations={entry.relations} />
    </section>
  );
}

const AREA_BASE = "grid min-h-[35px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1.5 text-left";
const AREA_ON = `${AREA_BASE} bg-[var(--surface-active)] font-medium text-ink`;
const AREA_OFF = `${AREA_BASE} text-secondary`;
const LIST_OPEN =
  "m-0 grid list-none gap-0.5 border-b border-line p-0 pb-2.5 min-[1180px]:sticky min-[1180px]:top-2 min-[1180px]:border-b-0 min-[1180px]:pb-0";
const LIST_CLOSED = "m-0 hidden list-none gap-0.5 p-0 min-[1180px]:sticky min-[1180px]:top-2 min-[1180px]:grid";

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
  const rows = [
    { id: "", label: t("all-areas"), count: p.allCount },
    ...p.areas.map((a) => ({ id: a.id, label: a.label, count: a.items.length })),
  ];
  return (
    <ul className={p.open ? LIST_OPEN : LIST_CLOSED} aria-label={t("areas-label")}>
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
}
