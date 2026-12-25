import { useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiDateTimeLabels,
  type UiDateTimePanelProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { resolveLabels } from "./labels.ts";
import { commitIso, partsOf, type DateTimeMonth, type DateTimeParts } from "./model.ts";
import { CalendarGrid, CalendarHeader } from "./panel-calendar.tsx";
import { ClockInputs } from "./panel-clock.tsx";

function initialMonth(parts: { readonly year: number; readonly month: number }): DateTimeMonth {
  return { year: parts.year, month: parts.month };
}

function panelLocale(raw: UiDateTimePanelProps): string {
  return raw.locale ?? localization()?.language() ?? "en";
}

function panelTestId(raw: UiDateTimePanelProps): string {
  return raw.testId ?? raw["data-testid"] ?? "date-time-panel";
}

function InvalidNotice({ text }: { readonly text: string }): ReactElement {
  return (
    <p className="ui-date-time-error" role="alert">
      {text}
    </p>
  );
}

interface FooterProps {
  readonly context: UiComponentContext;
  readonly labels: UiDateTimeLabels;
  readonly onClear: (() => void) | undefined;
  readonly commit: () => void;
}

function DateTimeFooter({ context, labels, onClear, commit }: FooterProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="ui-date-time-footer">
      {onClear === undefined ? null : (
        <Button type="button" size="default" variant="ghost" onClick={onClear} data-testid="date-time-clear">
          {labels.clear}
        </Button>
      )}
      <Button type="button" size="default" variant="default" onClick={commit} data-testid="date-time-done">
        {labels.done}
      </Button>
    </div>
  );
}

export default function DateTimePanelPlugin({
  context,
  props,
}: UiReactComponentProps<UiDateTimePanelProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiDateTimePanelProps;
  const labels = resolveLabels(raw.labels);
  const locale = panelLocale(raw);
  const initial = partsOf(raw.value);
  const [parts, setParts] = useState(() => initial);
  const [month, setMonth] = useState(() => initialMonth(initial));
  const [invalid, setInvalid] = useState(false);
  const testId = panelTestId(raw);
  const changeParts = (next: DateTimeParts): void => {
    setParts(next);
    setInvalid(false);
  };
  const choose = (date: Date): void => {
    changeParts({ ...parts, year: date.getFullYear(), month: date.getMonth(), day: date.getDate() });
  };
  const commit = (): void => {
    const iso = commitIso(parts, raw.value);
    if (iso === undefined) {
      setInvalid(true);
      return;
    }
    raw.onCommit(iso);
  };
  return (
    <div className="ui-date-time-panel" role="group" aria-label={labels.title} data-testid={testId}>
      <CalendarHeader context={context} month={month} locale={locale} labels={labels} setMonth={setMonth} />
      <CalendarGrid month={month} parts={parts} locale={locale} choose={choose} setMonth={setMonth} />
      <ClockInputs context={context} parts={parts} labels={labels} setParts={changeParts} />
      {invalid ? <InvalidNotice text={labels.invalid} /> : null}
      <DateTimeFooter context={context} labels={labels} onClear={raw.onClear} commit={commit} />
    </div>
  );
}
