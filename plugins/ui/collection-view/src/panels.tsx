import { useState, type ReactElement } from "react";
import {
  type QueryFilter,
  type QuerySort,
  type RowFieldMeta,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type FilterOp = "eq" | "neq" | "contains" | "is-empty" | "not-empty";

const FILTER_OPS: readonly {
  readonly value: FilterOp;
  readonly labelKey: "op-eq" | "op-neq" | "op-contains" | "op-is-empty" | "op-not-empty";
  readonly separatorBefore?: true;
}[] = [
  { value: "eq", labelKey: "op-eq" },
  { value: "neq", labelKey: "op-neq" },
  { value: "contains", labelKey: "op-contains" },
  { value: "is-empty", labelKey: "op-is-empty", separatorBefore: true },
  { value: "not-empty", labelKey: "op-not-empty" },
];

const opOptions = () =>
  FILTER_OPS.map((o) => ({
    value: o.value,
    label: t(o.labelKey),
    ...(o.separatorBefore ? { separatorBefore: true } : {}),
  }));

function FilterActions(p: {
  readonly context: UiComponentContext;
  readonly onApply: () => void;
  readonly onClear: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button type="button" variant="default" size="sm" data-testid="filter-apply" onClick={p.onApply}>
        {t("apply")}
      </Button>
      <Button type="button" variant="ghost" size="sm" data-testid="filter-clear" onClick={p.onClear}>
        {t("clear")}
      </Button>
    </>
  );
}

function FilterValueInput(p: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="text"
      aria-label={t("value")}
      placeholder={t("value")}
      value={p.value}
      className="w-40"
      data-testid="filter-value"
      onChange={(e) => {
        p.onChange(e.target.value);
      }}
    />
  );
}

export function FilterPanel(p: {
  readonly context: UiComponentContext;
  readonly fields: readonly RowFieldMeta[];
  readonly onApply: (filter?: QueryFilter) => void;
}): ReactElement {
  const [field, setField] = useState(p.fields[0]?.key ?? "");
  const [op, setOp] = useState<FilterOp>("eq");
  const [val, setVal] = useState("");
  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const needsVal = op !== "is-empty" && op !== "not-empty";
  const fieldOpts = p.fields.map((f) => ({ value: f.key, label: f.label }));
  const apply = () => {
    if (field) p.onApply(needsVal ? { op, field, value: val } : { op, field });
  };
  const clear = () => {
    setVal("");
    p.onApply(undefined);
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line p-2"
      data-testid="collection-filter-panel"
    >
      <ChoiceMenu label={t("field")} value={field} options={fieldOpts} onChange={setField} testId="filter-field" />
      <ChoiceMenu
        label={t("operator")}
        value={op}
        options={opOptions()}
        onChange={(n) => {
          setOp(n as FilterOp);
        }}
        testId="filter-op"
      />
      {needsVal ? <FilterValueInput context={p.context} value={val} onChange={setVal} /> : null}
      <FilterActions context={p.context} onApply={apply} onClear={clear} />
    </div>
  );
}

export function SortPanel(p: {
  readonly context: UiComponentContext;
  readonly fields: readonly RowFieldMeta[];
  readonly sort?: QuerySort;
  readonly onChange: (sort?: QuerySort) => void;
}): ReactElement {
  const sortable = p.fields.filter((f) => f.sortable);
  const field = p.sort?.field ?? sortable[0]?.key ?? "";
  const dir = p.sort?.direction ?? "asc";
  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const fieldOpts = sortable.map((f) => ({ value: f.key, label: f.label }));
  const onField = (next: string) => {
    p.onChange({ field: next, direction: dir });
  };
  const onToggle = () => {
    if (field) p.onChange({ field, direction: dir === "asc" ? "desc" : "asc" });
  };
  const onClear = () => {
    p.onChange(undefined);
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line p-2"
      data-testid="collection-sort-panel"
    >
      <ChoiceMenu label={t("field")} value={field} options={fieldOpts} onChange={onField} testId="sort-field" />
      <Button type="button" variant="outline" size="sm" data-testid="sort-direction" onClick={onToggle}>
        {dir === "asc" ? t("ascending") : t("descending")}
      </Button>
      <Button type="button" variant="ghost" size="sm" data-testid="sort-clear" onClick={onClear}>
        {t("clear")}
      </Button>
    </div>
  );
}
