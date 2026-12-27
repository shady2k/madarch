import type { ReactElement } from "react";
import type { UiButtonProps, UiCollectionViewProps, UiComponentContext, ViewSpec } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { defaultGroupField } from "./views.tsx";

interface BoardSummaryProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly onClose: () => void;
}

function fieldLabel(raw: UiCollectionViewProps, key: string): string {
  return raw.fields.find((f) => f.key === key)?.label ?? key;
}

function SummaryRow(p: { readonly label: string; readonly value: string; readonly testId: string }): ReactElement {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-line py-3 text-small">
      <dt className="shrink-0 text-muted">{p.label}</dt>
      <dd className="m-0 min-w-0 break-words text-right text-ink" data-testid={p.testId}>
        {p.value}
      </dd>
    </div>
  );
}

function recordsText(raw: UiCollectionViewProps, settings: ViewSpec): string {
  const filtered = settings.filter !== undefined || raw.state.search.trim().length > 0;
  return filtered ? t("board-records-filtered").replace("{{count}}", String(raw.data.total)) : t("board-records-all");
}

function orderText(raw: UiCollectionViewProps, settings: ViewSpec): string {
  if (!settings.sort) return t("board-order-source");
  const dir = settings.sort.direction === "asc" ? t("ascending") : t("descending");
  return `${fieldLabel(raw, settings.sort.field)} · ${dir}`;
}

export function BoardSummaryPanel(p: BoardSummaryProps): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const groupKey = defaultGroupField({ context: p.context, raw: p.raw, settings: p.settings, columns: p.columns });
  const groupText = groupKey ? fieldLabel(p.raw, groupKey) : t("no-grouping");
  const cardFieldsText = p.columns.map((col) => fieldLabel(p.raw, col)).join(" · ");
  return (
    <aside
      aria-label={t("board-summary-title")}
      className="flex w-full shrink-0 flex-col self-start rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 lg:sticky lg:top-4 lg:w-[290px]"
      data-testid="board-summary-panel"
    >
      <div className="flex items-center justify-between gap-2 pb-3">
        <h2 className="m-0 text-h2 leading-[var(--fs-h2-line)] font-semibold text-ink [font-family:var(--font-serif)]">
          {t("board-summary-title")}
        </h2>
        <Button type="button" variant="ghost" size="sm" data-testid="board-summary-close" onClick={p.onClose}>
          {t("board-summary-close")}
        </Button>
      </div>
      <dl className="m-0 flex flex-col">
        <SummaryRow
          label={t("board-summary-records")}
          value={recordsText(p.raw, p.settings)}
          testId="board-summary-records"
        />
        <SummaryRow
          label={t("board-summary-order")}
          value={orderText(p.raw, p.settings)}
          testId="board-summary-order"
        />
        <SummaryRow label={t("board-summary-grouping")} value={groupText} testId="board-summary-grouping" />
        <SummaryRow label={t("board-summary-on-card")} value={cardFieldsText} testId="board-summary-on-card" />
      </dl>
    </aside>
  );
}
