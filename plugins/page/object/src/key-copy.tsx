import type { ReactElement } from "react";
import { lookupLabel } from "@madarch/contract-i18n";
import type { UiComponentContext, UiCopyKeyProps, UiObjectBinding, UiObjectModel } from "@madarch/contract-ui";
import { fieldLabel, t } from "./messages.ts";

const ID_DISPLAY_LIMIT = 12;

function KeyCopy({
  context,
  value,
  full = value,
  label,
  iconOnly = false,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly full?: string;
  readonly label: string;
  readonly iconOnly?: boolean;
}): ReactElement {
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  return (
    <CopyKey
      value={value}
      full={full}
      label={label}
      iconOnly={iconOnly}
      {...(full !== value ? { testId: `copy-key-${full}` } : {})}
    />
  );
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
  return <KeyCopy context={context} value={value} full={value} label={label} iconOnly />;
}

export function headerKeyProperty(
  model: UiObjectModel,
): { readonly field: string; readonly value: string } | undefined {
  const field = model.schema.keyFields?.[0];
  if (!field || field === model.schema.titleField || model.schema.fieldRules[field]?.technical) return undefined;
  const value = model.properties[field];
  return typeof value === "string" && value ? { field, value } : undefined;
}

export function compactEntityId(id: string): string {
  return id.length <= ID_DISPLAY_LIMIT ? id : `${id.slice(0, ID_DISPLAY_LIMIT)}…`;
}

function idLabel(binding: UiObjectBinding): string {
  return lookupLabel(`entity.${binding.owner}`, binding.collection.locales, "field-id") ?? t("entity-id");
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
  const key = headerKeyProperty(model);
  if (key) {
    const label = fieldLabel(key.field, binding.owner, binding.collection.locales);
    return <KeyCopy context={context} value={key.value} label={label} />;
  }
  const id = typeof model.ref.id === "string" && model.ref.id ? model.ref.id : undefined;
  if (!id) return undefined;
  if (/-[0-9a-f]{64}$/.test(id)) return <KeyCopy context={context} value={id} label={idLabel(binding)} iconOnly />;
  return <KeyCopy context={context} value={compactEntityId(id)} full={id} label={idLabel(binding)} />;
}
