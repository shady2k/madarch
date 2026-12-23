import { useEffect, useState, type ReactElement } from "react";
import { type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available } from "./rows.tsx";
import { buildCron, formatTime, parseSimple } from "./schedule-cron.ts";
import { CronField, SchedulePresets, TimeField, WeekdayPicker } from "./schedule-fields.tsx";
import { SchedulePreview } from "./schedule-preview.tsx";

type Props = {
  readonly ctx: UiComponentContext;
  readonly cron: string;
  readonly timeZone: string;
  readonly preview?: string | undefined;
  readonly disabled: boolean;
  readonly change: (cron: string) => void;
};
function useScheduleState(cron: string, change: (cron: string) => void) {
  const [time, setTime] = useState("09:00");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  useEffect(() => {
    const parsed = parseSimple(cron);
    if (!parsed) return;
    setTime(formatTime(parsed.hour, parsed.minute));
    setDays(parsed.days);
  }, [cron]);
  const updateDays = (next: number[]) => {
    setDays(next);
    const nextCron = buildCron(time, next);
    if (nextCron) change(nextCron);
  };
  const updateTime = (next: string) => {
    setTime(next);
    const nextCron = buildCron(next, days);
    if (nextCron) change(nextCron);
  };
  return { time, days, updateDays, updateTime };
}
export function ScheduleHelper({ ctx, cron, timeZone, preview, disabled, change }: Props): ReactElement {
  const state = useScheduleState(cron, change);
  return (
    <div className="grid min-w-0 gap-3">
      <SchedulePresets ctx={ctx} cron={cron} timeZone={timeZone} disabled={disabled} change={change} />
      <WeekdayPicker ctx={ctx} days={state.days} disabled={disabled} update={state.updateDays} />
      <TimeField ctx={ctx} time={state.time} disabled={disabled} update={state.updateTime} />
      <CronField ctx={ctx} cron={cron} disabled={disabled} change={change} />
      {preview && available(ctx, preview) ? (
        <SchedulePreview ctx={ctx} op={preview} cron={cron} timeZone={timeZone} />
      ) : null}
    </div>
  );
}
