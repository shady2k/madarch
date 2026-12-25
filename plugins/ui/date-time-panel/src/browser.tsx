import { useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import { type UiButtonProps, type UiDateTimePanelProps, type UiReactComponentProps } from "@madarch/contract-ui";
import { resolveLabels } from "./labels.ts";
import { commitIso, partsOf, type DateTimeMonth } from "./model.ts";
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
  const Button = context.component<UiButtonProps>("ui.button");
  const testId = panelTestId(raw);
  const choose = (day: number): void => {
    setParts({ ...parts, year: month.year, month: month.month, day });
  };
  const commit = (): void => {
    raw.onCommit(commitIso(parts));
  };
  const clear = (): void => {
    raw.onClear?.();
  };
  return (
    <div className="ui-date-time-panel" data-testid={testId}>
      <CalendarHeader context={context} month={month} locale={locale} labels={labels} setMonth={setMonth} />
      <CalendarGrid context={context} month={month} parts={parts} locale={locale} labels={labels} choose={choose} />
      <ClockInputs context={context} parts={parts} labels={labels} setParts={setParts} />
      <div className="ui-date-time-footer">
        {raw.onClear === undefined ? null : (
          <Button type="button" size="default" variant="ghost" onClick={clear} data-testid="date-time-clear">
            {labels.clear}
          </Button>
        )}
        <Button type="button" size="default" variant="default" onClick={commit} data-testid="date-time-done">
          {labels.done}
        </Button>
      </div>
    </div>
  );
}
