import { useEffect, useState, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available } from "./rows.tsx";
import { buildCron, DAY_KEYS, DAYS, formatTime, parseSimple, PRESETS } from "./schedule-cron.ts";
import { SchedulePreview } from "./schedule-preview.tsx";

type Props = {
  readonly ctx: UiComponentContext;
  readonly cron: string;
  readonly timeZone: string;
  readonly disabled: boolean;
  readonly change: (cron: string) => void;
};
export function ScheduleHelper({ ctx, cron, timeZone, disabled, change }: Props): ReactElement {
  const [time, setTime] = useState("09:00");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  useEffect(() => {
    const parsed = parseSimple(cron);
    if (!parsed) return;
    setTime(formatTime(parsed.hour, parsed.minute));
    setDays(parsed.days);
  }, [cron]);
  const Input = ctx.component<UiInputProps>("ui.input");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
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
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("schedule-presets")}>
        <span className="text-small text-secondary">{t("schedule-presets")}</span>
        {PRESETS.map((preset) => (
          <Button
            key={preset.id}
            type="button"
            size="sm"
            variant={cron.trim() === preset.cron ? "secondary" : "outline"}
            aria-pressed={cron.trim() === preset.cron}
            disabled={disabled}
            onClick={() => {
              change(preset.cron);
            }}
          >
            {t(preset.key)}
          </Button>
        ))}
        <span className="text-small text-secondary">{t("time-zone-hint", { timeZone })}</span>
      </div>
      <div className="grid gap-1.5">
        <span className="text-small font-medium text-ink">{t("weekdays")}</span>
        <div className="flex flex-wrap gap-2">
          {DAYS.map((day) => (
            <Label key={day} inline>
              <Input
                type="checkbox"
                checked={days.includes(day)}
                disabled={disabled}
                onChange={({ target }) => {
                  const next = target.checked ? [...days, day] : days.filter((item) => item !== day);
                  updateDays(next);
                }}
              />
              {t(DAY_KEYS[day] ?? "weekdays")}
            </Label>
          ))}
        </div>
      </div>
      <Label stacked>
        {t("time")}
        <Input
          type="time"
          value={time}
          disabled={disabled}
          onChange={({ target }) => {
            updateTime(target.value);
          }}
        />
      </Label>
      <Label stacked>
        {t("cron")}
        <Input
          value={cron}
          disabled={disabled}
          placeholder={t("cron-example-value")}
          onChange={({ target }) => {
            change(target.value);
          }}
        />
      </Label>
      <p className="m-0 text-small text-secondary">{t("cron-example")}</p>
      {available(ctx, "automation.schedule.preview") ? (
        <SchedulePreview ctx={ctx} cron={cron} timeZone={timeZone} />
      ) : null}
    </div>
  );
}
