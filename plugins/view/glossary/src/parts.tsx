import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { statusLabel, type GlossaryTerm } from "./model.ts";

const ROW_CLS =
  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 rounded-none border-b border-[var(--border-subtle)] px-2 py-3 text-left min-[741px]:grid-cols-[136px_minmax(0,1fr)_auto] min-[741px]:items-center hover:bg-[var(--surface-hover)]";
const BOARD_BTN_CLS =
  "block !h-28 w-full overflow-hidden rounded-[var(--radius-panel)] border !border-line bg-[var(--surface-card)] px-3 py-2.5 text-left hover:bg-[var(--surface-hover)]";

type TermRowProps = { context: UiComponentContext; term: GlossaryTerm; onOpen: () => void };
export function TermRow({ context, term, onOpen }: TermRowProps): ReactElement {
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

type CardProps = { context: UiComponentContext; term: GlossaryTerm; onOpen: (term: GlossaryTerm) => void };
function BoardCard({ context, term, onOpen }: CardProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const open = () => {
    onOpen(term);
  };
  const mono = "block truncate text-[var(--fs-meta)] text-secondary [font-family:var(--font-mono)]";
  const def = "line-clamp-2 text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]";
  return (
    <Button variant="ghost" size="content" onClick={open} className={BOARD_BTN_CLS}>
      <span className={mono}>{term.identifier}</span>
      <span className="block truncate text-[var(--fs-body)] font-semibold text-ink">{term.name}</span>
      <span className={def}>{term.definition}</span>
    </Button>
  );
}
type ColProps = {
  context: UiComponentContext;
  code: string;
  label: string;
  items: readonly GlossaryTerm[];
  onOpen: (t: GlossaryTerm) => void;
};
function BoardColumn(p: ColProps): ReactElement {
  const [Badge, Card] = [p.context.component<UiBadgeProps>("ui.badge"), p.context.component("ui.card")];
  const content = (
    <>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-[var(--fs-small)] font-semibold text-ink">{p.label}</span>
        <Badge variant={p.code === "active" ? "proc" : "outline"}>{String(p.items.length)}</Badge>
      </div>
      <div className="grid gap-2">
        {p.items.map((term) => (
          <BoardCard key={term.id} context={p.context} term={term} onOpen={p.onOpen} />
        ))}
      </div>
    </>
  );
  return (
    <Card variant="reading" className="rounded-[var(--radius-panel)] bg-[var(--surface-soft)] p-3" content={content} />
  );
}
type BoardProps = { context: UiComponentContext; terms: readonly GlossaryTerm[]; onOpen: (t: GlossaryTerm) => void };
export function GlossaryBoard({ context, terms, onOpen }: BoardProps): ReactElement {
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

type FilterProps = { context: UiComponentContext; statusFilter: string; onChange: (value: string) => void };
export function FilterRow({ context, statusFilter, onChange }: FilterProps): ReactElement {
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
