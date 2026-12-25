import type { ReactElement, ReactNode } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiMetadataLineProps,
  UiObjectBinding,
  UiObjectModel,
  UiSyntaxTokenProps,
  UiTechnicalTextProps,
  UiTextProps,
} from "@madarch/contract-ui";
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

function hasComponent(context: UiComponentContext, id: string): boolean {
  return context.hasReactComponent !== undefined && context.hasReactComponent(id);
}

function rawToken(context: UiComponentContext, raw: string): ReactNode {
  if (!hasComponent(context, "ui.syntax-token")) return raw;
  const SyntaxToken = context.component<UiSyntaxTokenProps>("ui.syntax-token");
  return <SyntaxToken kind="plain">{raw}</SyntaxToken>;
}

function keyRawValue(context: UiComponentContext, raw: string): ReactNode {
  const token = rawToken(context, raw);
  if (hasComponent(context, "ui.technical-text")) {
    const TechnicalText = context.component<UiTechnicalTextProps>("ui.technical-text");
    return (
      <TechnicalText inline className="text-meta text-muted">
        {token}
      </TechnicalText>
    );
  }
  if (hasComponent(context, "ui.syntax-token")) return token;
  if (hasComponent(context, "ui.text")) {
    const Text = context.component<UiTextProps>("ui.text");
    return (
      <Text mono size="meta" tone="muted">
        {raw}
      </Text>
    );
  }
  return raw;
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
  const value = keyRawValue(context, raw);
  if (context.hasReactComponent?.("ui.metadata-line")) {
    const MetadataLine = context.component<UiMetadataLineProps>("ui.metadata-line");
    return <MetadataLine items={[{ label: "", value }]}>{button}</MetadataLine>;
  }
  return (
    <span className="inline-flex items-center gap-1 font-mono text-meta text-muted">
      {value}
      {button}
    </span>
  );
}
