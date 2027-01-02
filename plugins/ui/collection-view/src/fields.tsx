import type { ReactElement } from "react";
import {
  type JsonValue,
  type UiBadgeProps,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiFieldHeadingProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type FieldRow = Readonly<Record<string, JsonValue>>;
type HeadingConfig = NonNullable<UiCollectionViewProps["fieldHeading"]>;

function fieldText(row: FieldRow, field: string | undefined): string | undefined {
  if (!field) return undefined;
  const value = row[field];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function headingProps(row: FieldRow, config: HeadingConfig, label: string): UiFieldHeadingProps {
  const key = fieldText(row, config.keyField);
  const type = fieldText(row, config.typeField);
  const copy = fieldText(row, config.copyField);
  return {
    label,
    ...(key ? { name: key } : {}),
    ...(type ? { type } : {}),
    ...(copy ? { copyValue: copy } : {}),
  };
}

function emptyLabel(config: HeadingConfig): string {
  return `${config.testId ?? "collection-fields"}-empty`;
}

function ruleParts(value: JsonValue | undefined): readonly string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed && trimmed !== "—" ? [trimmed] : [];
  }
  return [];
}

function RuleBadges({
  context,
  value,
}: {
  readonly context: UiComponentContext;
  readonly value: JsonValue | undefined;
}): ReactElement {
  const parts = ruleParts(value);
  if (!parts.length) {
    return <span className="text-meta text-muted">—</span>;
  }
  const Badge = context.hasReactComponent?.("ui.badge") ? context.component<UiBadgeProps>("ui.badge") : undefined;
  if (!Badge)
    return <span className="min-w-0 [overflow-wrap:anywhere] text-meta text-secondary">{parts.join(" · ")}</span>;
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
      {parts.map((part) => (
        <Badge key={part} variant="outline" wrap>
          {part}
        </Badge>
      ))}
    </div>
  );
}

interface TablePartProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly config: HeadingConfig;
  readonly rulesField: string;
  readonly rows: readonly FieldRow[];
}

const TABLE_GRID = "grid min-w-0 grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)_minmax(0,1.2fr)] items-start gap-3";
const TABLE_GRID_WITH_PURPOSE =
  "grid min-w-0 grid-cols-[minmax(0,1.65fr)_minmax(0,0.45fr)_minmax(0,0.75fr)_minmax(0,2.15fr)] items-start gap-3";

function FieldsDesktopRow({
  context,
  row,
  config,
  rulesField,
  purposeField,
}: {
  readonly context: UiComponentContext;
  readonly row: FieldRow;
  readonly config: HeadingConfig;
  readonly rulesField: string;
  readonly purposeField?: string;
}): ReactElement | null {
  const label = fieldText(row, config.labelField);
  if (!label) return null;
  const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
  const key = fieldText(row, config.keyField);
  const purpose = purposeField ? fieldText(row, purposeField) : undefined;
  return (
    <div
      role="row"
      className={`${purposeField ? TABLE_GRID_WITH_PURPOSE : TABLE_GRID} px-3 py-1.5 text-small md:items-center md:py-1`}
    >
      <div role="cell" className="min-w-0">
        <Heading label={label} {...(key ? { name: key } : {})} />
      </div>
      <div role="cell" className="min-w-0 [overflow-wrap:anywhere] text-meta text-secondary">
        {fieldText(row, config.typeField) ?? "—"}
      </div>
      <div role="cell" className="min-w-0">
        <RuleBadges context={context} value={row[rulesField]} />
      </div>
      {purposeField ? (
        <div role="cell" className="min-w-0 break-words text-meta text-secondary">
          {purpose ?? "—"}
        </div>
      ) : null}
    </div>
  );
}

function FieldsDesktopTable({
  context,
  raw,
  config,
  rulesField,
  purposeField,
  rows,
}: TablePartProps & { readonly purposeField?: string }): ReactElement {
  const labelCol = raw.fields.find((f) => f.key === config.labelField)?.label ?? config.labelField;
  const typeCol = raw.fields.find((f) => f.key === (config.typeField ?? "kind"))?.label ?? "";
  const rulesCol = raw.fields.find((f) => f.key === rulesField)?.label ?? "";
  const purposeCol = purposeField ? (raw.fields.find((f) => f.key === purposeField)?.label ?? "") : "";
  return (
    <div
      role="table"
      aria-label={labelCol}
      className="hidden overflow-hidden rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] md:block"
    >
      <div
        role="row"
        className={`${purposeField ? TABLE_GRID_WITH_PURPOSE : TABLE_GRID} border-b border-line bg-[var(--surface-subtle)] px-3 py-1.5 text-meta font-medium text-secondary md:py-1`}
      >
        <div role="columnheader">{labelCol}</div>
        <div role="columnheader">{typeCol}</div>
        <div role="columnheader">{rulesCol}</div>
        {purposeField ? <div role="columnheader">{purposeCol}</div> : null}
      </div>
      <div role="rowgroup" className="divide-y divide-line">
        {rows.map((row, index) => (
          <FieldsDesktopRow
            key={`${fieldText(row, config.labelField) ?? "row"}-${String(index)}`}
            context={context}
            row={row}
            config={config}
            rulesField={rulesField}
            {...(purposeField ? { purposeField } : {})}
          />
        ))}
      </div>
    </div>
  );
}

function FieldsMobileCard({
  context,
  row,
  config,
  rulesField,
  rulesCol,
  purposeField,
}: {
  readonly context: UiComponentContext;
  readonly row: FieldRow;
  readonly config: HeadingConfig;
  readonly rulesField: string;
  readonly rulesCol: string;
  readonly purposeField?: string;
}): ReactElement | null {
  const label = fieldText(row, config.labelField);
  if (!label) return null;
  const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
  const type = fieldText(row, config.typeField);
  const key = fieldText(row, config.keyField);
  const copy = fieldText(row, config.copyField);
  const purpose = purposeField ? fieldText(row, purposeField) : undefined;
  return (
    <li className="flex min-w-0 flex-col gap-0 px-2.5 py-1 leading-tight md:gap-1.5 md:px-3 md:py-2 md:leading-normal">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Heading label={label} {...(key ? { name: key } : {})} {...(copy ? { copyValue: copy } : {})} />
        </div>
        {type ? (
          <span className="min-w-0 max-w-1/2 [overflow-wrap:anywhere] text-meta text-secondary">{type}</span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {rulesCol ? <span className="shrink-0 text-meta text-muted">{rulesCol}:</span> : null}
        <RuleBadges context={context} value={row[rulesField]} />
      </div>
      {purpose ? <p className="m-0 break-words text-meta leading-tight text-secondary">{purpose}</p> : null}
    </li>
  );
}

function FieldsMobileCards({
  context,
  raw,
  config,
  rulesField,
  purposeField,
  rows,
  testId,
}: TablePartProps & { readonly testId: string; readonly purposeField?: string }): ReactElement {
  const rulesCol = raw.fields.find((f) => f.key === rulesField)?.label ?? "";
  return (
    <ul
      className="m-0 list-none divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-0 md:hidden"
      data-testid={`${testId}-cards`}
    >
      {rows.map((row, index) => (
        <FieldsMobileCard
          key={`${fieldText(row, config.labelField) ?? "row"}-${String(index)}`}
          context={context}
          row={row}
          config={config}
          rulesField={rulesField}
          rulesCol={rulesCol}
          {...(purposeField ? { purposeField } : {})}
        />
      ))}
    </ul>
  );
}

function hasFieldKey(raw: UiCollectionViewProps, key: string): boolean {
  const fields = raw.fields;
  return (
    Array.isArray(fields) &&
    fields.some((item: NonNullable<UiCollectionViewProps["fields"]>[number]) => item.key === key)
  );
}

interface FieldsViewProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
}

export function FieldsView({ context, raw }: FieldsViewProps): ReactElement {
  const config = raw.fieldHeading ?? { labelField: "label" };
  const rows = raw.data.rows;
  if (!rows.length) {
    const text = raw.empty?.title ?? t("empty");
    if (context.hasReactComponent?.("ui.collection-message")) {
      const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
      return <Message kind="empty" text={text} testId={emptyLabel(config)} />;
    }
    return (
      <p data-testid={emptyLabel(config)} className="m-0 text-small text-muted">
        {text}
      </p>
    );
  }
  const testId = config.testId ?? "collection-fields";
  if (config.hintField && hasFieldKey(raw, config.hintField)) {
    const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
    const purposeField = config.purposeField && hasFieldKey(raw, config.purposeField) ? config.purposeField : undefined;
    const hintField = config.hintField;
    return (
      <ul
        data-testid={testId}
        className="m-0 grid list-none grid-cols-[minmax(0,1fr)] border-b border-[var(--border-subtle)] p-0"
      >
        {rows.map((row, index) => {
          const label = fieldText(row, config.labelField);
          if (!label) return null;
          const key = fieldText(row, config.keyField);
          const type = fieldText(row, config.typeField);
          const rules = config.rulesField ? ruleParts(row[config.rulesField]) : [];
          const meta = [...(type ? [type] : []), ...rules].join(" · ");
          const purpose = purposeField ? fieldText(row, purposeField) : undefined;
          const hint = fieldText(row, hintField);
          const showHint = hint && (!purpose || hint.trim() !== purpose.trim());
          return (
            <li
              key={`${key ?? label}-${String(index)}`}
              className="grid min-w-0 gap-1 border-t border-[var(--border-subtle)] py-2"
            >
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                <div className="min-w-0">
                  <Heading label={label} {...(key ? { name: key } : {})} />
                </div>
                {meta ? <span className="shrink-0 text-meta text-secondary">{meta}</span> : null}
              </div>
              {purpose ? (
                <p className="m-0! text-small leading-[1.45] text-secondary [overflow-wrap:anywhere]">{purpose}</p>
              ) : null}
              {showHint ? (
                <p className="m-0! text-small leading-[1.45] text-ink [overflow-wrap:anywhere]">{hint}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }
  if (config.rulesField && hasFieldKey(raw, config.rulesField)) {
    const purposeField = config.purposeField && hasFieldKey(raw, config.purposeField) ? config.purposeField : undefined;
    const tableProps = {
      context,
      config,
      rulesField: config.rulesField,
      rows,
      ...(purposeField ? { purposeField } : {}),
    };
    return (
      <div data-testid={testId} className="min-w-0">
        <FieldsDesktopTable {...tableProps} raw={raw} />
        <FieldsMobileCards {...tableProps} raw={raw} testId={testId} />
      </div>
    );
  }
  const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
  return (
    <ul data-testid={testId} className="m-0 flex list-none flex-col gap-2 p-0">
      {rows.map((row, index) => {
        const label = fieldText(row, config.labelField);
        if (!label) return null;
        return (
          <li key={`${label}-${String(index)}`} className="min-w-0">
            <Heading {...headingProps(row, config, label)} />
          </li>
        );
      })}
    </ul>
  );
}
