import { enumLabel } from "@madarch/contract-i18n";
import { hashHref, record, text, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import type { ReactElement } from "react";
import { t } from "./messages.ts";
import type { Row } from "./projection.ts";
import type { Projection } from "./projection-state.ts";
import { recordHref } from "./record-navigation.ts";
import type { ResolvedCollection } from "./use-collection.ts";

export interface ProjectionViewProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly rows: readonly Row[];
  readonly onInspect?: (selection: { row: Row; column: string; value: unknown }) => void;
}

type RecordLinkProps = Pick<ProjectionViewProps, "context" | "target" | "onInspect"> & { readonly row: Row };
const rowLabel = (target: ResolvedCollection, row: Row, column: string, id: unknown) => {
  const titleField = target.metadata.titleField;
  return text(row[column] ?? (titleField ? row[titleField] : undefined) ?? id);
};

const WRAPPED_BUTTON = "block max-w-full whitespace-normal text-left [overflow-wrap:anywhere]";

export function RecordLink({ context, target, row, onInspect }: RecordLinkProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const idField = target.metadata.detail?.idField ?? "id";
  const column = target.metadata.titleField ?? target.metadata.columns[0] ?? idField;
  const id = row[idField];
  const label = rowLabel(target, row, column, id);
  if (typeof id !== "string" && !onInspect) return <span className="[overflow-wrap:anywhere]">{label}</span>;
  const onClick = () => {
    if (onInspect) onInspect({ row, column, value: row[column] ?? label });
    else if (typeof id === "string")
      location.hash = recordHref(hashHref("collection", target.operation, id), context.scroll);
  };
  return (
    <Button variant="ghost" size="content" className={WRAPPED_BUTTON} onClick={onClick}>
      {label}
    </Button>
  );
}

export const keys = (target: ResolvedCollection, row: Row, index: number) =>
  text(row[target.metadata.detail?.idField ?? "id"] ?? index);

const BOARD_GRID = "grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2";
const BOARD_COLUMN = "flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] bg-[var(--surface-soft)] p-2";

function groupBuckets(rows: readonly Row[], field: string): Map<string, Row[]> {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    const key = text(row[field] ?? "");
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return buckets;
}

export function Board({ context, target, projection, rows, onInspect }: ProjectionViewProps): ReactElement {
  const buckets = groupBuckets(rows, projection.column);
  const column = projection.caps.columns.find(({ name }) => name === projection.column);
  const columns = new Set([...(column?.values ?? []), ...buckets.keys()]);
  const Card = context.component("ui.card");
  const secondaryField = projection.caps.columns.find((c) => c.name !== projection.column)?.name;
  const linkBase = { context, target, ...(onInspect ? { onInspect } : {}) };
  return (
    <div className={BOARD_GRID} data-testid="collection-board">
      {[...columns].map((value) => {
        const items = buckets.get(value);
        if (!items?.length) return null;
        const label = value
          ? enumLabel(target.owner ?? target.prefix, target.metadata.locales, value)
          : t("unassigned");
        return (
          <Card
            key={value}
            variant="reading"
            className={BOARD_COLUMN}
            title={`${label} · ${String(items.length)}`}
            content={items.map((row, index) => (
              <BoardCard
                key={keys(target, row, index)}
                {...linkBase}
                row={row}
                {...(secondaryField ? { secondaryField } : {})}
              />
            ))}
          />
        );
      })}
    </div>
  );
}

function boardCaption(target: ResolvedCollection, row: Row, field?: string): string {
  const value = field ? text(row[field] ?? "") : "";
  return value ? enumLabel(target.owner ?? target.prefix, target.metadata.locales, value) : "";
}

const keyFieldOf = (context: UiComponentContext, target: ResolvedCollection): string => {
  const configured = record(record(context.props?.table)?.boardKeyFields)?.[target.operation];
  return typeof configured === "string" ? configured : (target.metadata.detail?.idField ?? "id");
};

function boardCardKey(context: UiComponentContext, target: ResolvedCollection, row: Row): string {
  return text(row[keyFieldOf(context, target)] ?? row[target.metadata.detail?.idField ?? "id"] ?? "");
}

function BoardCard(p: RecordLinkProps & { readonly secondaryField?: string }): ReactElement {
  const { context, target, row, secondaryField } = p;
  const Card = context.component("ui.card");
  const key = boardCardKey(context, target, row);
  const caption = boardCaption(target, row, secondaryField);
  return (
    <Card
      className="min-h-28 shadow-none"
      content={
        <div className="flex flex-col gap-1">
          {key ? (
            <span className="min-w-0 break-words [overflow-wrap:anywhere] font-mono text-meta text-muted">{key}</span>
          ) : null}
          <div className="min-h-[4.75em] text-small leading-[1.5]">
            <RecordLink {...p} />
          </div>
          <span className="text-small text-secondary">{caption || "\u00a0"}</span>
        </div>
      }
    />
  );
}
