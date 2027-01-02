import { useEffect, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { str, type Source } from "./data.ts";
import { t, type Bindings } from "./messages.ts";

type OpenSource = Extract<Source, { restricted: false }>;
function citedLines(note?: string): number[] | undefined {
  if (!note || !/^\d+(?:[-–]\d+)?(?:,\s*\d+(?:[-–]\d+)?)*$/.test(note)) return undefined;
  const lines = new Set<number>();
  for (const part of note.split(",")) {
    const range = parseRange(part);
    if (!range) return undefined;
    const [first, last] = range;
    for (let n = first; n <= last; n++) lines.add(n);
    if (lines.size > 200) return undefined;
  }
  return [...lines];
}
function parseRange(part: string) {
  const [first, last = first] = part.trim().split(/[-–]/).map(Number);
  return first && last && Number.isSafeInteger(last) && first <= last && last - first < 200
    ? ([first, last] as const)
    : null;
}
function selectionFor(source: OpenSource) {
  const lines = citedLines(source.note);
  return lines ? { lines } : { lineStart: source.evidence?.lineStart, lineEnd: source.evidence?.lineEnd };
}
const excerptOp = (ctx: UiComponentContext, b?: Bindings) => {
  const op = b?.operations?.excerpt;
  return op && ctx.operations.some(({ name }) => name === op) ? op : undefined;
};
async function fetchExcerpt(ctx: UiComponentContext, source: OpenSource, bindings?: Bindings) {
  const [path, commitSha, op] = [str(source.evidence?.path), str(source.evidence?.commitSha), excerptOp(ctx, bindings)];
  if (!path || !commitSha || !op) return null;
  const input = { path, commitSha, statementId: source.statementId, sourceId: source.target, ...selectionFor(source) };
  return record(await ctx.invoke(op, input, ctx.signal).catch(() => null)) ?? null;
}
function numbered(content: string, lines: readonly (number | undefined)[]): string {
  return content
    .split("\n")
    .map((text, i) => `${lines[i] === undefined ? "" : String(lines[i])}  ${text}`)
    .join("\n");
}
function excerptText(row: object, key: string): string | undefined {
  const text = record(row)?.[key];
  return typeof text === "string" ? text : undefined;
}
function readExcerpt(value: object, f: Bindings["excerptFields"]) {
  const row = record(value);
  if (!f || !row) return null;
  const [content, lines] = [row[f.content], row[f.lines]];
  if (typeof content !== "string" || !Array.isArray(lines)) return null;
  return {
    path: excerptText(row, f.path),
    content: numbered(
      content,
      lines.map((line) => (typeof line === "number" ? line : undefined)),
    ),
    commitSha: excerptText(row, f.commitSha),
    digest: excerptText(row, "digest"),
  };
}
type ExcerptProps = { context: UiComponentContext; source: OpenSource; bindings?: Bindings | undefined };
export function Excerpt({ context, source, bindings }: ExcerptProps) {
  const [value, setValue] = useState<Awaited<ReturnType<typeof fetchExcerpt>>>();
  useEffect(() => {
    let active = true;
    void fetchExcerpt(context, source, bindings).then((next) => {
      if (active) setValue(next);
    });
    return () => {
      active = false;
    };
  }, [context.operations, context.invoke, context.signal, source, bindings]);
  if (value === undefined) return <span className="ui-visually-hidden">{t("loading")}</span>;
  if (value?.binary === true) return <p>{t("binary")}</p>;
  const excerpt = value ? readExcerpt(value, bindings?.excerptFields) : null;
  if (!excerpt) return <p>{t("excerpt-unavailable")}</p>;
  const [File, List] = [context.component("ui.file-card"), context.component("ui.definition-list")];
  return (
    <>
      <File path={excerpt.path} content={excerpt.content} />
      <List
        items={[
          { id: "commit", label: t("excerpt-commit"), value: excerpt.commitSha },
          { id: "digest", label: t("excerpt-digest"), value: excerpt.digest },
        ]}
      />
    </>
  );
}
