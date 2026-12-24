import type { ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { DAY_KEYS, DAYS, PRESETS } from "./schedule-cron.ts";

type CtxProps = { readonly ctx: UiComponentContext };
type DisabledProps = CtxProps & { readonly disabled: boolean };
export function SchedulePresets({
  ctx,
  cron,
  disabled,
  timeZone,
  change,
}: DisabledProps & { readonly cron: string; readonly timeZone: string; readonly change: (cron: string) => void }) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const active = cron.trim();
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("schedule-presets")}>
      <span className="text-small text-secondary">{t("schedule-presets")}</span>
      {PRESETS.map((preset) => (
        <Button
          key={preset.id}
          type="button"
          size="sm"
          variant={active === preset.cron ? "default" : "outline"}
          aria-pressed={active === preset.cron}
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
  );
}
export function WeekdayPicker({
  ctx,
  days,
  disabled,
  update,
}: DisabledProps & { readonly days: readonly number[]; readonly update: (days: number[]) => void }) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
  return (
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
                update(target.checked ? [...days, day] : days.filter((item) => item !== day));
              }}
            />
            {t(DAY_KEYS[day] ?? "weekdays")}
          </Label>
        ))}
      </div>
    </div>
  );
}
export function TimeField({
  ctx,
  time,
  disabled,
  update,
}: DisabledProps & { readonly time: string; readonly update: (time: string) => void }): ReactElement {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
  return (
    <Label stacked>
      {t("time")}
      <Input
        type="time"
        value={time}
        disabled={disabled}
        onChange={({ target }) => {
          update(target.value);
        }}
      />
    </Label>
  );
}
export function CronField({
  ctx,
  cron,
  disabled,
  change,
}: DisabledProps & { readonly cron: string; readonly change: (cron: string) => void }): ReactElement {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
  return (
    <>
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
    </>
  );
}
