import type { ReactElement } from "react";
import {
  type JsonValue,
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

export function FieldsView({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
}): ReactElement {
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
  const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
  return (
    <ul data-testid={config.testId ?? "collection-fields"} className="m-0 flex list-none flex-col gap-2 p-0">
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
