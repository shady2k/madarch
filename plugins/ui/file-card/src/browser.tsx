import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import { record, type UiBadgeProps, type UiReactComponentProps } from "@madarch/contract-ui";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function readFileProps(context: UiReactComponentProps["context"]) {
  const data = record(context.data);
  const props = context.props;
  const pick = (key: string) => str(props?.[key]) ?? str(data?.[key]);
  const rawContent = props?.content ?? data?.content;
  return {
    path: pick("path") ?? t("unknown"),
    language: pick("language"),
    lineRange: pick("lines"),
    content: typeof rawContent === "string" ? rawContent : undefined,
  };
}

export default function FileCardComponent({ context }: UiReactComponentProps): ReactElement {
  const { path, language, lineRange, content } = readFileProps(context);
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <section className="ui-file-card rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 truncate font-mono text-small font-medium text-ink">{path}</div>
          <div className="flex flex-wrap items-center gap-1">
            <Fragment>
              {language ? <Badge variant="outline">{language}</Badge> : null}
              {lineRange ? <span className="text-meta text-muted">{lineRange}</span> : null}
            </Fragment>
          </div>
        </div>
        {content !== undefined ? (
          <div className="overflow-x-auto rounded-[var(--radius-row)] border border-line bg-[var(--surface-code)] p-3">
            <pre className="m-0 font-mono text-small text-ink">{content}</pre>
          </div>
        ) : null}
      </div>
    </section>
  );
}
