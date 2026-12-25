import type { ReactElement, ReactNode } from "react";
import { cn, type UiCriteriaItem, type UiCriteriaListProps, type UiReactComponentProps } from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

interface CriteriaEntry {
  readonly id?: string;
  readonly label: ReactNode;
}

function objectEntry(raw: object, index: number): CriteriaEntry | undefined {
  const item = raw as Partial<Record<keyof UiCriteriaItem, unknown>>;
  const label = str(item.label) ?? str(item.text) ?? str(item.content);
  return label ? { id: str(item.id) ?? String(index), label } : undefined;
}

function parseEntry(raw: unknown, index: number): CriteriaEntry | undefined {
  if (typeof raw === "string") {
    const label = str(raw);
    return label ? { id: String(index), label } : undefined;
  }
  return raw && typeof raw === "object" ? objectEntry(raw, index) : undefined;
}

function criteriaEntries(raw: UiCriteriaListProps): readonly CriteriaEntry[] {
  const source = raw.items ?? raw.criteria ?? [];
  return Array.isArray(source)
    ? source.map(parseEntry).filter((item): item is CriteriaEntry => item !== undefined)
    : [];
}

function CriteriaRow({ entry, index }: { readonly entry: CriteriaEntry; readonly index: number }): ReactElement {
  return (
    <li data-criteria-index={String(index)} className="flex min-w-0 items-start gap-2 text-small text-ink">
      <span
        aria-hidden="true"
        className="inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line px-1.5 py-0.5 font-mono text-meta text-muted"
      >
        {String(index + 1)}
      </span>
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{entry.label}</span>
    </li>
  );
}

export default function CriteriaListPlugin({
  context,
  props,
}: UiReactComponentProps<UiCriteriaListProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiCriteriaListProps;
  const entries = criteriaEntries(raw);
  if (!entries.length) {
    if (raw.empty === undefined || raw.empty === null) return null;
    return (
      <p data-testid="criteria-empty" className="m-0 text-small text-muted">
        {raw.empty as ReactNode}
      </p>
    );
  }
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "criteria-list";
  return (
    <ol data-testid={testId} className={cn("ui-criteria-list m-0 flex list-none flex-col gap-1.5 p-0", raw.className)}>
      {entries.map((entry, index) => (
        <CriteriaRow key={entry.id ?? String(index)} entry={entry} index={index} />
      ))}
    </ol>
  );
}
