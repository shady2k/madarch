import type { ReactElement } from "react";
import { DayPicker, type ClassNames, type CustomComponents, type RootProps } from "react-day-picker";
import { enUS, ru, type DayPickerLocale } from "react-day-picker/locale";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiDateTimeLabels,
  type UiIconProps,
} from "@madarch/contract-ui";
import { monthTitle, shiftMonth, type DateTimeMonth, type DateTimeParts } from "./model.ts";

const CALENDAR_CLASS_NAMES: Partial<ClassNames> = {
  root: "ui-date-time-calendar",
  months: "ui-date-time-months",
  month: "ui-date-time-month-panel",
  month_grid: "ui-date-time-days",
  weekdays: "ui-date-time-weekdays",
  weekday: "ui-date-time-weekday",
  weeks: "ui-date-time-weeks",
  week: "ui-date-time-week",
  day: "ui-date-time-day",
  day_button: "ui-date-time-day-button",
  selected: "ui-date-time-day-selected",
  today: "ui-date-time-day-today",
};

function CalendarRoot({ rootRef: _rootRef, ...rest }: RootProps): ReactElement {
  void _rootRef;
  return <div {...rest} data-testid="date-time-days" />;
}

function EmptyCaption(): ReactElement {
  return <span hidden />;
}

const CALENDAR_COMPONENTS: Partial<CustomComponents> = {
  Root: CalendarRoot,
  MonthCaption: EmptyCaption,
};

interface CalendarHeaderProps {
  readonly context: UiComponentContext;
  readonly month: DateTimeMonth;
  readonly locale: string;
  readonly labels: UiDateTimeLabels;
  readonly setMonth: (month: DateTimeMonth) => void;
}

export function CalendarHeader({ context, month, locale, labels, setMonth }: CalendarHeaderProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="ui-date-time-header">
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={labels.previous}
        data-testid="date-time-previous"
        onClick={() => {
          setMonth(shiftMonth(month, -1));
        }}
      >
        <Icon name="chevron-left" size={15} />
      </Button>
      <span className="ui-date-time-month" role="status" aria-live="polite" data-testid="date-time-month">
        {monthTitle(month, locale)}
      </span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={labels.next}
        data-testid="date-time-next"
        onClick={() => {
          setMonth(shiftMonth(month, 1));
        }}
      >
        <Icon name="chevron-right" size={15} />
      </Button>
    </div>
  );
}

function pickerLocale(locale: string): DayPickerLocale {
  return locale.toLowerCase().startsWith("ru") ? ru : enUS;
}

interface CalendarGridProps {
  readonly month: DateTimeMonth;
  readonly parts: DateTimeParts;
  readonly locale: string;
  readonly choose: (date: Date) => void;
  readonly setMonth: (month: DateTimeMonth) => void;
}

export function CalendarGrid({ month, parts, locale, choose, setMonth }: CalendarGridProps): ReactElement {
  return (
    <DayPicker
      mode="single"
      selected={new Date(parts.year, parts.month, parts.day, 12)}
      month={new Date(month.year, month.month, 1, 12)}
      onSelect={(next) => {
        if (next !== undefined) choose(next);
      }}
      onMonthChange={(next) => {
        setMonth({ year: next.getFullYear(), month: next.getMonth() });
      }}
      locale={pickerLocale(locale)}
      weekStartsOn={1}
      hideNavigation
      showOutsideDays={false}
      classNames={CALENDAR_CLASS_NAMES}
      components={CALENDAR_COMPONENTS}
    />
  );
}
