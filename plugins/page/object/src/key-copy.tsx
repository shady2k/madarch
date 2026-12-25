import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiObjectBinding, UiObjectModel } from "@madarch/contract-ui";
import { fieldLabel, t } from "./messages.ts";

export function KeyCopyButton({
  context,
  value,
  label,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly label: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const title = t("copy-key", { field: label });
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      copyValue={value}
      aria-label={title}
      title={title}
      data-testid={`copy-key-${value}`}
    />
  );
}

function keyFieldOf(model: UiObjectModel): string | undefined {
  const field = model.schema.keyFields?.[0];
  if (!field || model.schema.fieldRules[field]?.technical) return undefined;
  return field;
}

function keyValueOf(model: UiObjectModel, field: string): string | undefined {
  const raw = field === model.schema.titleField ? model.title : model.properties[field];
  return typeof raw === "string" && raw ? raw : undefined;
}

export function HeaderKeyControl({
  context,
  model,
  binding,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
}): ReactElement | undefined {
  const field = keyFieldOf(model);
  const raw = field ? keyValueOf(model, field) : undefined;
  if (!field || !raw) return undefined;
  const label = fieldLabel(field, binding.owner, binding.collection.locales);
  const button = <KeyCopyButton context={context} value={raw} label={label} />;
  if (field === model.schema.titleField) return button;
  return (
    <span className="inline-flex items-center gap-1 font-mono text-meta text-muted">
      {raw}
      {button}
    </span>
  );
}
