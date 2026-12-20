import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import {
  Badge,
  ChoiceMenu,
  Disclosure,
  DisclosureSummary,
  InlineGroup,
  Input,
  Metadata,
  Paragraph,
  Preformatted,
  Stack,
  Text,
  type ChoiceMenuOption,
} from "@madarch/ui-primitives";

type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  readonly id: string;
  readonly at: string;
  readonly level: LogLevel;
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
}

const levels = (): readonly ChoiceMenuOption[] => [
  { value: "", label: t("all-levels") },
  { value: "debug", label: t("debug") },
  { value: "info", label: t("info") },
  { value: "warn", label: t("warn") },
  { value: "error", label: t("error") },
];

const LEVEL_SET = new Set<string>(["debug", "info", "warn", "error"]);
const strOr = (v: unknown, fb: string): string => (typeof v === "string" ? v : fb);

function parseLevel(raw: unknown): LogLevel {
  return typeof raw === "string" && LEVEL_SET.has(raw) ? (raw as LogLevel) : "info";
}

function parseEntry(raw: unknown, idx: number): LogEntry | undefined {
  const row = record(raw);
  if (!row || typeof row.message !== "string") return undefined;
  const detail = strOr(row.detail, "");
  return {
    id: strOr(row.id, String(idx)),
    at: strOr(row.at, ""),
    level: parseLevel(row.level),
    source: strOr(row.source, "log"),
    message: row.message,
    ...(detail ? { detail } : {}),
  };
}

function readEntries(context: UiReactComponentProps["context"]): readonly LogEntry[] {
  const data = record(context.data);
  const raw: unknown = context.props?.entries ?? data?.entries ?? data?.items ?? context.data;
  return Array.isArray(raw) ? raw.map(parseEntry).filter((entry): entry is LogEntry => entry !== undefined) : [];
}

function LogRow({ entry }: { readonly entry: LogEntry }): ReactElement {
  return (
    <div className="rounded-[var(--radius-row)] border border-line bg-[var(--surface-card)] px-3 py-2">
      <Stack gap={1}>
        <InlineGroup gap={1} className="items-center">
          <Badge variant="outline">{entry.level}</Badge>
          <Metadata>{entry.source}</Metadata>
          {entry.at ? <Metadata>{entry.at}</Metadata> : null}
        </InlineGroup>
        <Text className="text-small text-ink">{entry.message}</Text>
        {entry.detail ? (
          <Disclosure>
            <DisclosureSummary>{t("detail")}</DisclosureSummary>
            <Preformatted>{entry.detail}</Preformatted>
          </Disclosure>
        ) : null}
      </Stack>
    </div>
  );
}

export default function LogViewerComponent({ context }: UiReactComponentProps): ReactElement {
  const entries = readEntries(context);
  const [level, setLevel] = useState("");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = entries.filter((entry) => {
    if (level && entry.level !== level) return false;
    return !needle || `${entry.source} ${entry.message} ${entry.detail ?? ""}`.toLowerCase().includes(needle);
  });

  return (
    <Stack gap={2} className="ui-log-viewer">
      <InlineGroup gap={2} className="items-center">
        <Input
          type="search"
          aria-label={t("filter-logs")}
          placeholder={t("filter-logs")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <ChoiceMenu label={t("level")} value={level} options={levels()} onChange={setLevel} />
      </InlineGroup>
      {visible.length ? (
        visible.map((entry) => <LogRow key={entry.id} entry={entry} />)
      ) : (
        <Paragraph className="text-small text-muted">{t("no-log-entries")}</Paragraph>
      )}
    </Stack>
  );
}
