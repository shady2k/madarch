import type { ReactElement, ReactNode } from "react";
import { cn, type UiReactComponentProps, type UiReadingLayoutProps } from "@madarch/contract-ui";

export default function ReadingLayoutPlugin({
  context,
  props,
}: UiReactComponentProps<UiReadingLayoutProps>): ReactElement {
  const raw = (props ?? context.props ?? { main: null }) as UiReadingLayoutProps;
  const hasAside = raw.aside !== undefined && raw.aside !== null;
  const hasAfter = raw.after !== undefined && raw.after !== null;
  const testId = raw.testId ?? raw["data-testid"] ?? "reading-layout";

  return (
    <section
      data-testid={testId}
      className={cn(
        "ui-reading-layout r-layout min-w-0 pb-14 font-sans text-[15px] leading-[1.55] text-ink",
        raw.className,
      )}
    >
      {raw.heading ? (
        <div className="rl-heading flex flex-wrap items-center justify-between gap-3">{raw.heading as ReactNode}</div>
      ) : null}
      {raw.lead ? (
        <div className="rl-lead my-3 max-w-[810px] text-[18px] leading-[1.55] [text-wrap:pretty] min-[1041px]:mb-[30px] min-[1041px]:mt-4 min-[1041px]:text-[20px]">
          {raw.lead as ReactNode}
        </div>
      ) : null}
      <div
        className={cn(
          "rl-grid min-w-0 items-start grid grid-cols-[minmax(0,1fr)] gap-7",
          hasAside && "rl-grid-with-aside",
        )}
      >
        <div className="rl-main grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">{raw.main as ReactNode}</div>
        {hasAside ? (
          <div className="rl-aside grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">{raw.aside as ReactNode}</div>
        ) : null}
        {hasAfter ? (
          <div className="rl-after grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">{raw.after as ReactNode}</div>
        ) : null}
      </div>
    </section>
  );
}
