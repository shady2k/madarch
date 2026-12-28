import type { ReactElement } from "react";
import { type UiButtonProps, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogArea } from "./model.ts";

const AREA_BASE = "grid min-h-[35px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1.5 text-left";
const AREA_ON = `${AREA_BASE} bg-[var(--surface-active)] font-medium text-ink`;
const AREA_OFF = `${AREA_BASE} text-secondary`;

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
    <li data-testid={`catalog-area-${p.id || "all"}`}>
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
        <span className="shrink-0 text-right tabular-nums text-small text-secondary">{String(p.count)}</span>
      </Button>
    </li>
  );
}

type MenuProps = {
  readonly context: UiComponentContext;
  readonly areas: readonly CatalogArea[];
  readonly allCount: number;
  readonly selectedArea: string;
  readonly selectedLabel: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (areaId: string) => void;
};
function AreaOptions(p: MenuProps): ReactElement {
  const rows = [
    { id: "", label: t("all-areas"), count: p.allCount },
    ...p.areas.map((a) => ({ id: a.id, label: a.label, count: a.items.length })),
  ];
  return (
    <ul
      className="m-0 grid list-none gap-0.5 p-0"
      aria-label={t("areas-label")}
      id="catalog-area-menu"
      data-testid="catalog-area-menu"
    >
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
export function AreaMenu(p: MenuProps): ReactElement {
  const Card = p.context.component("ui.card");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Icon = p.context.component<UiIconProps>("ui.icon");
  return (
    <div className="contents min-[1180px]:block min-[1180px]:min-w-0">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={p.open}
        aria-controls="catalog-area-menu"
        data-testid="catalog-area-toggle"
        className="col-start-1 row-start-1 h-[var(--control-page)] max-w-full justify-self-start min-[1180px]:hidden"
        onClick={p.onToggle}
      >
        <span className="truncate">{p.selectedLabel}</span>
        <Icon name="chevron-down" size={14} className={p.open ? "rotate-180" : ""} />
      </Button>
      <Card
        variant="ruled"
        className={p.open ? "col-span-full row-start-2 mt-1 min-[1180px]:mt-0" : "hidden min-[1180px]:block"}
        content={<AreaOptions {...p} />}
      />
    </div>
  );
}
