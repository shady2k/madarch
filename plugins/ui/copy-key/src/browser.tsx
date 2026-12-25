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
}: {
  readonly context: UiReactComponentProps<UiCopyKeyProps>["context"];
  readonly copyValue: string;
  readonly title: string;
  readonly testId: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      copyValue={copyValue}
      aria-label={title}
      title={title}
      data-testid={testId}
    />
  );
}

export default function CopyKeyPlugin({ context, props }: UiReactComponentProps<UiCopyKeyProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCopyKeyProps;
  const value = typeof raw.value === "string" ? raw.value : "";
  const title = copyTitle(typeof raw.label === "string" ? raw.label : undefined);
  const button = (
    <CopyButton
      context={context}
      copyValue={typeof raw.full === "string" ? raw.full : value}
      title={title}
      testId={typeof raw.testId === "string" ? raw.testId : `copy-key-${value}`}
    />
  );
  if (raw.iconOnly) return button;
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !OWN_PROPS.has(key))) as SpanRest;
  return (
    <span
      {...rest}
      className={cn("ui-copy-key inline-flex min-w-0 items-center gap-1 font-mono text-meta text-muted", raw.className)}
    >
      {value}
      {button}
    </span>
  );
}
