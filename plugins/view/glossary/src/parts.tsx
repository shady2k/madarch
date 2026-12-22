import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { facetValuesOf, statusLabel, type GlossaryEnv, type GlossaryTerm } from "./model.ts";

const ROW_CLS =
  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 rounded-none border-b border-[var(--border-subtle)] px-2 py-3 text-left min-[741px]:grid-cols-[136px_minmax(0,1fr)_auto] min-[741px]:items-center hover:bg-[var(--surface-hover)]";
const BOARD_BTN_CLS =
  "block !h-28 w-full overflow-hidden rounded-[var(--radius-panel)] border !border-line bg-[var(--surface-card)] px-3 py-2.5 text-left hover:bg-[var(--surface-hover)]";

export function TermRow(p: {
  readonly env: GlossaryEnv;
  readonly term: GlossaryTerm;
  readonly onOpen: () => void;
}): ReactElement {
  const [Badge, Button] = [
    p.env.context.component<UiBadgeProps>("ui.badge"),
    p.env.context.component<UiButtonProps>("ui.button"),
  ];
  const def = p.env.schema?.facetValues[0];
  return (
    <Button variant="ghost" size="content" onClick={p.onOpen} className={ROW_CLS}>
      <span className="text-[var(--fs-code)] text-secondary [font-family:var(--font-mono)] [overflow-wrap:anywhere]">
        {p.term.key}
      </span>
      <span className="col-span-2 row-start-2 min-w-0 min-[741px]:col-span-1 min-[741px]:col-start-2 min-[741px]:row-start-1">
        <span className="block text-[var(--fs-body)] font-semibold text-ink">{p.term.title}</span>
        <span className="block text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]">
          {p.term.summary}
        </span>
      </span>
      {p.term.facet ? (
        <Badge variant={def && p.term.facet !== def ? "outline" : "proc"} className="justify-self-end">
          {statusLabel(p.term.facet, p.env.descriptor)}
        </Badge>
      ) : null}
    </Button>
  );
}

type CardProps = { readonly env: GlossaryEnv; readonly term: GlossaryTerm; readonly onOpen: (t: GlossaryTerm) => void };
function BoardCard({ env, term, onOpen }: CardProps): ReactElement {
  const Button = env.context.component<UiButtonProps>("ui.button");
  const open = () => {
    onOpen(term);
  };
  const mono = "block truncate text-[var(--fs-meta)] text-secondary [font-family:var(--font-mono)]";
  const def = "line-clamp-2 text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]";
  return (
    <Button variant="ghost" size="content" onClick={open} className={BOARD_BTN_CLS}>
      <span className={mono}>{term.key}</span>
      <span className="block truncate text-[var(--fs-body)] font-semibold text-ink">{term.title}</span>
      <span className={def}>{term.summary}</span>
    </Button>
  );
}

type ColProps = {
  readonly env: GlossaryEnv;
  readonly label: string;
  readonly isDefault: boolean;
  readonly items: readonly GlossaryTerm[];
  readonly onOpen: (t: GlossaryTerm) => void;
};
function BoardColumn(p: ColProps): ReactElement {
  const [Badge, Card] = [p.env.context.component<UiBadgeProps>("ui.badge"), p.env.context.component("ui.card")];
  const content = (
    <>
      <div className="flex items-center gap-2">
        <span className="text-[var(--fs-small)] font-semibold text-ink">{p.label}</span>
        <Badge variant={p.isDefault ? "proc" : "outline"}>{String(p.items.length)}</Badge>
      </div>
      <div className="grid gap-2">
        {p.items.map((term) => (
          <BoardCard key={term.id} env={p.env} term={term} onOpen={p.onOpen} />
        ))}
      </div>
    </>
  );
  return <Card variant="soft" content={content} />;
}

export function GlossaryBoard(p: {
  readonly env: GlossaryEnv;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (t: GlossaryTerm) => void;
}): ReactElement {
  const values = facetValuesOf(p.env.schema, p.terms);
  const groups = values.map((code) => ({
    code,
    label: statusLabel(code, p.env.descriptor),
    items: p.terms.filter((x) => x.facet === code),
  }));
  return (
    <div className="grid grid-cols-1 items-start gap-4 min-[741px]:grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
      {groups
        .filter(({ items }) => items.length > 0)
        .map(({ code, label, items }) => (
          <BoardColumn
            key={code}
            env={p.env}
            label={label}
            isDefault={code === values[0]}
            items={items}
            onOpen={p.onOpen}
          />
        ))}
    </div>
  );
}

export function FilterRow(p: {
  readonly env: GlossaryEnv;
  readonly values: readonly string[];
  readonly facetFilter: string;
  readonly onChange: (v: string) => void;
}): ReactElement {
  const Button = p.env.context.component<UiButtonProps>("ui.button");
  const opt = (value: string, label: string) => {
    const active = p.facetFilter === value;
    return (
      <Button
        key={value || "__all__"}
        variant={active ? "outline" : "ghost"}
        size="sm"
        aria-pressed={active}
        {...(active && { className: "bg-[var(--surface-active)] text-ink" })}
        onClick={() => {
          p.onChange(value);
        }}
      >
        {label}
      </Button>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2.5">
      {opt("", t("all-statuses"))}
      {p.values.map((v) => opt(v, statusLabel(v, p.env.descriptor)))}
    </div>
  );
}
