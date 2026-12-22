import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { statusLabel, type GlossaryTerm } from "./model.ts";

const ROW_CLS =
  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 rounded-none border-b border-[var(--border-subtle)] px-2 py-3 text-left min-[741px]:grid-cols-[136px_minmax(0,1fr)_auto] min-[741px]:items-center hover:bg-[var(--surface-hover)]";
const BOARD_BTN_CLS =
  "block !h-28 w-full overflow-hidden rounded-[var(--radius-panel)] border !border-line bg-[var(--surface-card)] px-3 py-2.5 text-left hover:bg-[var(--surface-hover)]";

export function TermRow({
  context,
  term,
  onOpen,
}: {
  readonly context: UiComponentContext;
  readonly term: GlossaryTerm;
  readonly onOpen: () => void;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button variant="ghost" size="content" onClick={onOpen} className={ROW_CLS}>
      <span className="text-[var(--fs-code)] text-secondary [font-family:var(--font-mono)] [overflow-wrap:anywhere]">
        {term.identifier}
      </span>
      <span className="col-span-2 row-start-2 min-w-0 min-[741px]:col-span-1 min-[741px]:col-start-2 min-[741px]:row-start-1">
        <span className="block text-[var(--fs-body)] font-semibold text-ink">{term.name}</span>
        <span className="block text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]">
          {term.definition}
        </span>
      </span>
      <Badge variant={term.status === "deprecated" ? "outline" : "proc"} className="justify-self-end">
        {statusLabel(term.status)}
      </Badge>
    </Button>
  );
}

function BoardColumn(p: {
  readonly context: UiComponentContext;
  readonly code: string;
  readonly label: string;
  readonly items: readonly GlossaryTerm[];
  readonly onOpen: (term: GlossaryTerm) => void;
}): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <section className="min-w-0 rounded-[var(--radius-panel)] bg-[var(--surface-soft)] p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-[var(--fs-small)] font-semibold text-ink">{p.label}</span>
        <Badge variant={p.code === "active" ? "proc" : "outline"}>{String(p.items.length)}</Badge>
      </div>
      <div className="grid gap-2">
        {p.items.map((term) => (
          <Button
            key={term.id}
            variant="ghost"
            size="content"
            onClick={() => {
              p.onOpen(term);
            }}
            className={BOARD_BTN_CLS}
          >
            <span className="block truncate text-[var(--fs-meta)] text-secondary [font-family:var(--font-mono)]">
              {term.identifier}
            </span>
            <span className="block truncate text-[var(--fs-body)] font-semibold text-ink">{term.name}</span>
            <span className="line-clamp-2 text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]">
              {term.definition}
            </span>
          </Button>
        ))}
      </div>
    </section>
  );
}

export function GlossaryBoard({
  context,
  terms,
  onOpen,
}: {
  readonly context: UiComponentContext;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (term: GlossaryTerm) => void;
}): ReactElement {
  const cols: readonly (readonly [string, string])[] = [
    ["active", t("status-active")],
    ["deprecated", t("status-deprecated")],
  ];
  const groups = cols.map(([code, label]) => ({ code, label, items: terms.filter((term) => term.status === code) }));
  return (
    <div className="grid grid-cols-1 items-start gap-4 min-[741px]:grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
      {groups
        .filter(({ items }) => items.length > 0)
        .map(({ code, label, items }) => (
          <BoardColumn key={code} context={context} code={code} label={label} items={items} onOpen={onOpen} />
        ))}
    </div>
  );
}

export function FilterRow({
  context,
  statusFilter,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly statusFilter: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const opt = (value: string, label: string) => (
    <Button
      variant={statusFilter === value ? "outline" : "ghost"}
      size="sm"
      aria-pressed={statusFilter === value}
      {...(statusFilter === value ? { className: "bg-[var(--surface-active)] text-ink" } : {})}
      onClick={() => {
        onChange(value);
      }}
    >
      {label}
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2.5">
      {opt("", t("all-statuses"))}
      {opt("active", t("status-active"))}
      {opt("deprecated", t("status-deprecated"))}
    </div>
  );
}
