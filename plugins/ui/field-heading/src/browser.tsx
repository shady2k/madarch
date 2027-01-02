import type { ReactElement } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiCopyKeyProps,
  type UiFieldHeadingProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function FieldType({
  context,
  type,
}: {
  readonly context: UiReactComponentProps<UiFieldHeadingProps>["context"];
  readonly type: string;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="outline">{type}</Badge>;
}

function FieldKeyCopy({
  context,
  value,
  label,
}: {
  readonly context: UiReactComponentProps<UiFieldHeadingProps>["context"];
  readonly value: string;
  readonly label: string;
}): ReactElement {
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  return <CopyKey value={value} full={value} label={label} testId={`copy-key-${value}`} />;
}

function fieldKeyOf(raw: UiFieldHeadingProps): string | undefined {
  return str(raw.keyName) ?? str(raw.fieldKey) ?? str(raw.name) ?? str(raw.field);
}

function fieldTypeOf(raw: UiFieldHeadingProps): string | undefined {
  return str(raw.type) ?? str(raw.fieldType) ?? str(raw.kind);
}

function fieldTestId(raw: UiFieldHeadingProps, fieldKey: string | undefined, label: string): string {
  return str(raw.testId) ?? str(raw["data-testid"]) ?? `field-heading-${fieldKey ?? label}`;
}

function FieldKeyLabel({
  fieldKey,
  label,
}: {
  readonly fieldKey: string | undefined;
  readonly label: string;
}): ReactElement | null {
  if (!fieldKey || fieldKey === label) return null;
  return <span className="field-heading-key font-mono text-meta text-muted">{fieldKey}</span>;
}

function resolveRaw(
  props: UiFieldHeadingProps | undefined,
  context: UiReactComponentProps<UiFieldHeadingProps>["context"],
): UiFieldHeadingProps {
  return (props ?? context.props ?? {}) as UiFieldHeadingProps;
}

export default function FieldHeadingPlugin({
  context,
  props,
}: UiReactComponentProps<UiFieldHeadingProps>): ReactElement {
  const raw = resolveRaw(props, context);
  const label = str(raw.label) ?? "";
  const fieldKey = fieldKeyOf(raw);
  const type = fieldTypeOf(raw);
  const copyValue = str(raw.copyValue) ?? str(raw.keyValue);
  return (
    <div
      data-testid={fieldTestId(raw, fieldKey, label)}
      className={cn("ui-field-heading flex min-w-0 flex-wrap items-baseline gap-1.5", raw.className)}
    >
      <span className="field-heading-label text-small font-medium text-ink">{label}</span>
      <FieldKeyLabel fieldKey={fieldKey} label={label} />
      {type ? <FieldType context={context} type={type} /> : null}
      {copyValue ? <FieldKeyCopy context={context} value={copyValue} label={raw.copyLabel ?? label} /> : null}
    </div>
  );
}
