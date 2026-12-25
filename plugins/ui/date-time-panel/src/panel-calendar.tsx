import type { ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiDateTimeLabels,
  type UiIconProps,
} from "@madarch/contract-ui";
import {
  dayLabel,
  monthGrid,
  monthTitle,
  shiftMonth,
  weekdays,
  type DateTimeMonth,
  type DateTimeParts,
} from "./model.ts";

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
      <span className="ui-date-time-month" data-testid="date-time-month">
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

function DayCell({
  context,
  year,
  month,
  day,
  selected,
  locale,
  choose,
}: {
  readonly context: UiComponentContext;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly selected: boolean;
  readonly locale: string;
  readonly choose: (day: number) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      size="icon-sm"
      variant={selected ? "default" : "ghost"}
      aria-label={dayLabel(year, month, day, locale)}
      aria-pressed={selected}
      onClick={() => {
        choose(day);
      }}
    >
      {day}
    </Button>
  );
}

interface CalendarGridProps {
  readonly context: UiComponentContext;
  readonly month: DateTimeMonth;
  readonly parts: DateTimeParts;
  readonly locale: string;
  readonly labels: UiDateTimeLabels;
  readonly choose: (day: number) => void;
}

export function CalendarGrid({ context, month, parts, locale, labels, choose }: CalendarGridProps): ReactElement {
  const grid = monthGrid(month.year, month.month);
  const cells = Array.from({ length: grid.offset + grid.days }, (_, index) =>
    index < grid.offset ? null : index - grid.offset + 1,
  );
  const selected = (day: number): boolean =>
    parts.day === day && parts.month === month.month && parts.year === month.year;
  return (
    <div className="ui-date-time-days" role="grid" aria-label={labels.title} data-testid="date-time-days">
      {weekdays(locale).map((word, index) => (
        <span key={`weekday-${String(index)}`} className="ui-date-time-weekday">
          {word}
        </span>
      ))}
      {cells.map((day, index) =>
        day === null ? (
          <span key={`empty-${String(index)}`} aria-hidden="true" />
        ) : (
          <DayCell
            key={`day-${String(day)}`}
            context={context}
            year={month.year}
            month={month.month}
            day={day}
            selected={selected(day)}
            locale={locale}
            choose={choose}
          />
        ),
      )}
    </div>
  );
}
