import { useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiDateTimeFieldProps,
  type UiDateTimeLabels,
  type UiDateTimePanelProps,
  type UiDialogProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface FieldLabels {
  readonly none: string;
  readonly title: string;
  readonly close: string;
}

function formatDateTime(value: string, locale: string): string {
  if (value === "") return "";
  const held = new Date(value);
  if (Number.isNaN(held.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(held);
}

function resolveFieldLabels(labels?: Partial<UiDateTimeLabels>): FieldLabels {
  return {
    none: labels?.none ?? t("none"),
    title: labels?.title ?? t("title"),
    close: labels?.close ?? t("close"),
  };
}

function fieldTrigger(
  context: UiComponentContext,
  raw: UiDateTimeFieldProps,
  locale: string,
  labels: FieldLabels,
  testId: string | undefined,
): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const shown = raw.value === "" ? labels.none : formatDateTime(raw.value, locale);
  return (
    <Button
      type="button"
      variant="outline"
      size="default"
      icon="calendar"
      className={cn("ui-date-time-trigger w-full min-w-0 justify-start gap-2 sm:w-48", raw.className)}
      aria-label={`${raw.label}: ${shown}`}
      {...(raw.disabled === undefined ? {} : { disabled: raw.disabled })}
      {...(raw.id === undefined ? {} : { id: raw.id })}
      {...(raw.title === undefined ? {} : { title: raw.title })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      {...(raw["aria-describedby"] === undefined ? {} : { "aria-describedby": raw["aria-describedby"] })}
    >
      <span className="min-w-0 truncate">{shown}</span>
    </Button>
  );
}

function DateTimeFieldBody({
  context,
  raw,
  locale,
  setOpen,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiDateTimeFieldProps;
  readonly locale: string;
  readonly setOpen: (open: boolean) => void;
}): ReactElement {
  const Panel = context.component<UiDateTimePanelProps>("ui.date-time-panel");
  return (
    <Panel
      value={raw.value}
      locale={locale}
      {...(raw.labels === undefined ? {} : { labels: raw.labels })}
      onCommit={(next) => {
        raw.onChange(next);
        setOpen(false);
      }}
      onClear={() => {
        raw.onChange("");
        setOpen(false);
      }}
    />
  );
}

export default function DateTimeFieldPlugin({
  context,
  props,
}: UiReactComponentProps<UiDateTimeFieldProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiDateTimeFieldProps;
  const [open, setOpen] = useState(false);
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  const locale = raw.locale ?? localization()?.language() ?? "en";
  const labels = resolveFieldLabels(raw.labels);
  const testId = raw.testId ?? raw["data-testid"];
  const trigger = fieldTrigger(context, raw, locale, labels, testId);
  return (
    <Dialog
      title={raw.label}
      subtitle={labels.title}
      closeLabel={labels.close}
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
    >
      <DateTimeFieldBody context={context} raw={raw} locale={locale} setOpen={setOpen} />
    </Dialog>
  );
}
