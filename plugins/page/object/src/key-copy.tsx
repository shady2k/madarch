import type { ReactElement } from "react";
import type { UiComponentContext, UiCopyKeyProps, UiObjectBinding, UiObjectModel } from "@madarch/contract-ui";
import { fieldLabel } from "./messages.ts";

function KeyCopy({
  context,
  value,
  label,
  iconOnly = false,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly label: string;
  readonly iconOnly?: boolean;
}): ReactElement {
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  return <CopyKey value={value} full={value} label={label} iconOnly={iconOnly} />;
}

export function KeyCopyButton({
  context,
  value,
  label,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly label: string;
}): ReactElement {
  return <KeyCopy context={context} value={value} label={label} iconOnly />;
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
  if (field === model.schema.titleField) return <KeyCopyButton context={context} value={raw} label={label} />;
  return <KeyCopy context={context} value={raw} label={label} />;
}
