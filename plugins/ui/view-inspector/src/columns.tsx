import type { ReactElement } from "react";
import { type RowFieldMeta, type UiButtonProps, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function orderedFields(fields: readonly RowFieldMeta[], visible: readonly string[]): readonly RowFieldMeta[] {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const shown = visible.map((k) => byKey.get(k)).filter((f): f is RowFieldMeta => f !== undefined);
  const visSet = new Set(visible);
  return [...shown, ...fields.filter((f) => !visSet.has(f.key))];
}

export function toggleColumn(visible: readonly string[], key: string): readonly string[] {
  if (visible.includes(key)) return visible.length > 1 ? visible.filter((k) => k !== key) : visible;
  return [...visible, key];
}

export function moveColumn(visible: readonly string[], key: string, delta: -1 | 1): readonly string[] {
  const idx = visible.indexOf(key);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= visible.length) return visible;
  const copy = [...visible];
  const [item] = copy.splice(idx, 1);
  if (item !== undefined) copy.splice(nextIdx, 0, item);
  return copy;
}

function ReorderButtons(p: {
  readonly context: UiComponentContext;
  readonly fieldKey: string;
  readonly visIndex: number;
  readonly visTotal: number;
  readonly onMove: (delta: -1 | 1) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Icon = p.context.component<UiIconProps>("ui.icon");
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("move-up")}
        disabled={p.visIndex <= 0}
        data-testid={`inspector-up-${p.fieldKey}`}
        onClick={() => {
          p.onMove(-1);
        }}
      >
        <Icon name="arrow-up" size={12} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("move-down")}
        disabled={p.visIndex >= p.visTotal - 1}
        data-testid={`inspector-down-${p.fieldKey}`}
        onClick={() => {
          p.onMove(1);
        }}
      >
        <Icon name="arrow-down" size={12} />
      </Button>
    </div>
  );
}

function ColumnCheckbox(p: { readonly context: UiComponentContext; readonly checked: boolean }): ReactElement {
  const Icon = p.context.component<UiIconProps>("ui.icon");
  const border = p.checked ? "border-ink text-ink" : "border-[var(--text-muted)]";
  return (
    <span
      aria-hidden="true"
      className={`grid size-3.5 shrink-0 place-items-center rounded-[4px] border bg-transparent ${border}`}
    >
      {p.checked ? <Icon name="check" size={10} /> : null}
    </span>
  );
}

export function ColumnRow(p: {
  readonly context: UiComponentContext;
  readonly field: RowFieldMeta;
  readonly checked: boolean;
  readonly visIndex: number;
  readonly visTotal: number;
  readonly onToggle: () => void;
  readonly onMove: (delta: -1 | 1) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex min-h-[37px] items-center justify-between gap-1" data-testid={`inspector-col-${p.field.key}`}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={p.checked}
        className="h-auto min-h-[37px] min-w-0 flex-1 justify-start gap-2.5 truncate rounded-none px-0.5 py-2"
        data-testid={`inspector-toggle-${p.field.key}`}
        onClick={p.onToggle}
      >
        <ColumnCheckbox context={p.context} checked={p.checked} />
        <span className="truncate">{p.field.label}</span>
      </Button>
      {p.checked ? (
        <ReorderButtons
          context={p.context}
          fieldKey={p.field.key}
          visIndex={p.visIndex}
          visTotal={p.visTotal}
          onMove={p.onMove}
        />
      ) : null}
    </div>
  );
}
