import { useEffect, useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import { type UiComponentContext, type UiPageLoadingProps, jsonObject, type JsonValue } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type PreviewProps = {
  readonly ctx: UiComponentContext;
  readonly op: string;
  readonly cron: string;
  readonly timeZone: string;
};
type State = { items?: string[]; error?: boolean };
const PREVIEW_DELAY_MS = 250;
function useOccurrences({ ctx, op, cron, timeZone }: PreviewProps): State {
  const [state, setState] = useState<State>({});
  useEffect(() => {
    setState({});
    if (!cron.trim() || !timeZone.trim()) return undefined;
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, ctx.signal]);
    const timer = setTimeout(() => {
      void ctx.invoke(op, { cron, timeZone, count: 5 }, signal).then(
        (reply) => {
          const raw = jsonObject(reply as JsonValue | undefined)?.occurrences;
          const items = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
          if (!signal.aborted) setState({ items });
        },
        () => {
          if (!signal.aborted) setState({ error: true });
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [ctx, op, cron, timeZone]);
  return state;
}
function formatOccurrence(iso: string, timeZone: string): string {
  try {
    const lang = localization()?.language() ?? "en";
    return new Date(iso).toLocaleString(lang, { timeZone, dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}
function OccurrenceList({ items, timeZone }: { readonly items: readonly string[]; readonly timeZone: string }) {
  return items.length ? (
    <ul className="m-0 grid gap-1 pl-4 text-small text-secondary">
      {items.map((item) => (
        <li key={item}>
          <time dateTime={item}>{formatOccurrence(item, timeZone)}</time>
        </li>
      ))}
    </ul>
  ) : (
    <p className="m-0 text-small text-secondary">{t("next-runs-empty")}</p>
  );
}
export function SchedulePreview(props: PreviewProps): ReactElement | null {
  const state = useOccurrences(props);
  if (!props.cron.trim() || !props.timeZone.trim()) return null;
  const PageLoading = props.ctx.component<UiPageLoadingProps>("ui.page-loading");
  return (
    <div className="relative grid gap-1" data-testid="schedule-preview">
      <p className="m-0 text-small font-medium text-ink">{t("next-runs")}</p>
      {state.error ? (
        <p className="m-0 text-small text-secondary">{t("preview-error")}</p>
      ) : state.items ? (
        <OccurrenceList items={state.items} timeZone={props.timeZone} />
      ) : (
        <PageLoading label={t("loading")} variant="strip" />
      )}
    </div>
  );
}
