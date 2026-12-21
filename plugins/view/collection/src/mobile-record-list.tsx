import type { ReactElement } from "react";
import { enumLabel } from "@madarch/contract-i18n";
import {
  hashHref,
  text,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { followRecord } from "./record-navigation.ts";
import type { ResolvedCollection } from "./use-collection.ts";

const BADGE_COLS = new Set(["status", "state", "priority", "severity", "kind", "type"]);
const DONE_STATES = new Set(["done", "completed", "closed", "active", "verified", "approved"]);
const ACTIVE_STATES = new Set(["in_progress", "in_review", "open", "proposed", "review"]);
const RISK_STATES = new Set(["blocked", "rejected", "failed", "deprecated", "urgent", "critical", "p0", "high"]);
const KEY_STATES = new Set(["medium", "p1", "normal", "warning"]);

function badgeVariant(value: string): UiBadgeVariant {
  const key = value.trim().toLowerCase();
  if (DONE_STATES.has(key)) return "code";
  if (ACTIVE_STATES.has(key)) return "arch";
  if (RISK_STATES.has(key)) return "attention";
  if (KEY_STATES.has(key)) return "key";
  return "neutral";
}

type InspectFn = (selection: { row: Record<string, unknown>; column: string; value: unknown }) => void;
interface ListProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly rows: readonly Record<string, unknown>[];
  readonly onInspect?: InspectFn;
}
type RowProps = Omit<ListProps, "rows"> & { readonly row: Record<string, unknown> };

function rowKey(target: ResolvedCollection, row: Record<string, unknown>, idx: number): string {
  const id = row[target.metadata.detail?.idField ?? "id"];
  return typeof id === "string" && id ? id : String(idx);
}

function RowTitle({ target, row, primary }: Pick<RowProps, "target" | "row"> & { readonly primary: string }) {
  const id = row[target.metadata.detail?.idField ?? "id"];
  const title = text(row[primary] ?? row.title ?? row.name ?? id);
  const cls = "min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-body font-medium leading-[1.3] text-ink";
  if (typeof id === "string" && id) {
    return (
      <a href={hashHref("collection", target.operation, id)} className={`${cls} no-underline hover:underline`}>
        {title}
      </a>
    );
  }
  return <span className={cls}>{title}</span>;
}

function MetaCell({ context, target, row, column, onInspect }: RowProps & { readonly column: string }) {
  const raw = text(row[column]);
  if (!raw || raw === "—") return null;
  const label = enumLabel(target.prefix, target.metadata.locales, raw);
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const content = BADGE_COLS.has(column.toLowerCase()) ? (
    <Badge variant={badgeVariant(raw)} status>
      {label}
    </Badge>
  ) : (
    <span className="min-w-0 break-words text-meta text-muted">{label}</span>
  );
  if (!onInspect) return content;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full"
      onClick={() => {
        onInspect({ row, column, value: row[column] });
      }}
    >
      {content}
    </Button>
  );
}

function InspectBtn({ context, row, column, onInspect }: Omit<RowProps, "target"> & { readonly column: string }) {
  if (!onInspect) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0"
      onClick={() => {
        onInspect({ row, column, value: row[column] });
      }}
    >
      {t("details")}
    </Button>
  );
}

function MobileRow({ context, target, row, onInspect }: RowProps): ReactElement {
  const cols = target.metadata.columns;
  const primary = cols[0] ?? "title";
  const secondary = cols.slice(1, 4);
  const inspect = onInspect ? { onInspect } : {};
  return (
    <div className="flex min-w-0 flex-col gap-1 py-2" data-testid="mobile-record-row">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <RowTitle target={target} row={row} primary={primary} />
        {secondary.length === 0 ? <InspectBtn context={context} row={row} column={primary} {...inspect} /> : null}
      </div>
      {secondary.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {secondary.map((col) => (
            <MetaCell key={col} context={context} target={target} row={row} column={col} {...inspect} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MobileRecordList({ context, target, rows, onInspect }: ListProps): ReactElement {
  const inspect = onInspect ? { onInspect } : {};
  return (
    <div
      className="flex min-w-0 w-full flex-col divide-y divide-line border-y border-line md:hidden"
      data-testid="mobile-record-list"
      onClick={followRecord}
    >
      {rows.map((row, idx) => (
        <MobileRow key={rowKey(target, row, idx)} context={context} target={target} row={row} {...inspect} />
      ))}
    </div>
  );
}
