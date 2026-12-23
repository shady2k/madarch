import { useEffect, useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available } from "./rows.tsx";

type Props = { readonly ctx: UiComponentContext; readonly cron: string; readonly timeZone: string };
export function SchedulePreview({ ctx, cron, timeZone }: Props): ReactElement | null {
  const [state, setState] = useState<{ items?: string[]; error?: boolean }>({});
  useEffect(() => {
    if (!cron.trim() || !timeZone.trim()) return undefined;
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, ctx.signal]);
    void ctx.invoke("automation.schedule.preview", { cron, timeZone, count: 5 }, signal).then(
      (reply) => {
        const raw = record(reply)?.occurrences;
        const items = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
        if (!signal.aborted) setState({ items });
      },
      () => {
        if (!signal.aborted) setState({ error: true });
      },
    );
    return () => {
      ac.abort();
    };
  }, [ctx, cron, timeZone]);
  const lang = localization()?.language() ?? "en";
  const format = (iso: string) => {
    try {
      return new Date(iso).toLocaleString(lang, { timeZone, dateStyle: "medium", timeStyle: "short" });
    } catch {
      return iso;
    }
  };
  return (
    <div className="grid gap-1" data-testid="schedule-preview">
      <p className="m-0 text-small font-medium text-ink">{t("next-runs")}</p>
      {state.error ? (
        <p className="m-0 text-small text-secondary">{t("preview-error")}</p>
      ) : state.items ? (
        state.items.length ? (
          <ul className="m-0 grid gap-1 pl-4 text-small text-secondary">
            {state.items.map((item) => (
              <li key={item}>
                <time dateTime={item}>{format(item)}</time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-small text-secondary">{t("next-runs-empty")}</p>
        )
      ) : (
        <p className="m-0 text-small text-secondary">{t("loading")}</p>
      )}
    </div>
  );
}
