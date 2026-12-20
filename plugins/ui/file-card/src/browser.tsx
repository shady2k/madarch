import { Fragment, type ReactElement } from "react";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { Badge, CodeFrame, FileTitle, InlineGroup, Metadata, Preformatted, Stack } from "@madarch/ui-primitives";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function readFileProps(context: UiReactComponentProps["context"]) {
  const data = record(context.data);
  const props = context.props;
  const pick = (key: string) => str(props?.[key]) ?? str(data?.[key]);
  const rawContent = props?.content ?? data?.content;
  return {
    path: pick("path") ?? "unknown",
    language: pick("language"),
    lineRange: pick("lines"),
    content: typeof rawContent === "string" ? rawContent : undefined,
  };
}

export default function FileCardComponent({ context }: UiReactComponentProps): ReactElement {
  const { path, language, lineRange, content } = readFileProps(context);
  return (
    <section className="ui-file-card rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3">
      <Stack gap={1}>
        <InlineGroup gap={2} className="items-center justify-between">
          <FileTitle>{path}</FileTitle>
          <InlineGroup gap={1}>
            <Fragment>
              {language ? <Badge variant="outline">{language}</Badge> : null}
              {lineRange ? <Metadata>{lineRange}</Metadata> : null}
            </Fragment>
          </InlineGroup>
        </InlineGroup>
        {content !== undefined ? (
          <CodeFrame>
            <Preformatted>{content}</Preformatted>
          </CodeFrame>
        ) : null}
      </Stack>
    </section>
  );
}
