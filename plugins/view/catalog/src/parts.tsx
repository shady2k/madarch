import type { ReactElement } from "react";
import { hashHref, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogArea, CatalogEntry } from "./model.ts";

const LINK_BTN =
  "inline-flex h-[var(--control-compact)] shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent bg-[var(--action-bg)] px-3 text-[var(--fs-small)] font-semibold text-[var(--action-ink)] no-underline hover:opacity-90";

function FieldsList({ fields }: { readonly fields: CatalogEntry["fields"] }): ReactElement {
  if (!fields.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-fields")}</p>;
  return (
    <div className="flex flex-col">
      {fields.map((field) => (
        <div
          key={field.name}
          className="grid grid-cols-2 gap-2.5 border-b border-[var(--border-subtle)] py-2 [overflow-wrap:anywhere]"
        >
          <span className="text-[var(--fs-body)] text-ink">{field.name}</span>
          <span className="text-[var(--fs-small)] text-secondary">{field.kind}</span>
        </div>
      ))}
    </div>
  );
}

function RelationsBadges({
  context,
  relations,
}: {
  readonly context: UiComponentContext;
  readonly relations: readonly string[];
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  if (!relations.length) return <p className="m-0 text-[var(--fs-small)] text-muted">{t("no-relations")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {relations.map((rel) => (
        <Badge key={rel} variant="outline">
          {rel}
        </Badge>
      ))}
    </div>
  );
}

export function CatalogDetail({
  context,
  entry,
  onBack,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly onBack: () => void;
}): ReactElement {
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
        <a href={href} className={LINK_BTN}>
          {isGlossary ? t("open-glossary") : t("open-records")}
        </a>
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

const AREA_ON = "h-auto min-h-[35px] w-full justify-between bg-[var(--surface-active)] px-2.5 font-medium text-ink";
const AREA_OFF = "h-auto min-h-[35px] w-full justify-between px-2.5 text-secondary";
const LIST_OPEN =
  "m-0 grid list-none gap-0.5 border-b border-line p-0 pb-2.5 min-[1180px]:sticky min-[1180px]:top-2 min-[1180px]:border-b-0 min-[1180px]:pb-0";
const LIST_CLOSED = "m-0 hidden list-none gap-0.5 p-0 min-[1180px]:sticky min-[1180px]:top-2 min-[1180px]:grid";

function AreaRow(p: {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <li>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={p.active}
        onClick={() => {
          p.onSelect(p.id);
        }}
        className={p.active ? AREA_ON : AREA_OFF}
      >
        <span className="truncate">{p.label}</span>
        <span className="tabular-nums text-[var(--fs-small)] text-secondary">{String(p.count)}</span>
      </Button>
    </li>
  );
}

export function AreaMenu(p: {
  readonly context: UiComponentContext;
  readonly areas: readonly CatalogArea[];
  readonly allCount: number;
  readonly selectedArea: string;
  readonly open: boolean;
  readonly onSelect: (areaId: string) => void;
}): ReactElement {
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
