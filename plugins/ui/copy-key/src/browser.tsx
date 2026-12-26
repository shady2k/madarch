import type { ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiCopyKeyProps,
  type UiHtmlProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const OWN_PROPS = new Set(["value", "full", "label", "iconOnly", "testId", "className"]);

type SpanRest = Omit<UiHtmlProps, "className">;

function copyTitle(label: string | undefined): string {
  return label ? t("copy-key", { field: label }) : t("copy-key-generic");
}

function CopyButton({
  context,
  copyValue,
  title,
  testId,
  attrs,
  className,
}: {
  readonly context: UiReactComponentProps<UiCopyKeyProps>["context"];
  readonly copyValue: string;
  readonly title: string;
  readonly testId: string;
  readonly attrs?: SpanRest | undefined;
  readonly className?: string | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const htmlAttrs = attrs ?? {};
  return (
    <Button
      {...htmlAttrs}
      type="button"
      variant="ghost"
      size="icon-sm"
      copyValue={copyValue}
      aria-label={htmlAttrs["aria-label"] ?? title}
      title={htmlAttrs.title ?? title}
      data-testid={htmlAttrs["data-testid"] ?? testId}
      {...(className !== undefined ? { className } : {})}
    />
  );
}

export default function CopyKeyPlugin({ context, props }: UiReactComponentProps<UiCopyKeyProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCopyKeyProps;
  const value = typeof raw.value === "string" ? raw.value : "";
  const title = copyTitle(typeof raw.label === "string" ? raw.label : undefined);
  const copyValue = typeof raw.full === "string" ? raw.full : value;
  const testId = typeof raw.testId === "string" ? raw.testId : `copy-key-${value}`;
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !OWN_PROPS.has(key))) as SpanRest;
  if (raw.iconOnly) {
    return (
      <CopyButton
        context={context}
        copyValue={copyValue}
        title={title}
        testId={testId}
        attrs={rest}
        className={raw.className}
      />
    );
  }
  return (
    <span
      {...rest}
      className={cn("ui-copy-key inline-flex min-w-0 items-center gap-1 font-mono text-meta text-muted", raw.className)}
    >
      {value}
      <CopyButton context={context} copyValue={copyValue} title={title} testId={testId} />
    </span>
  );
}
