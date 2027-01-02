import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import {
  record,
  type UiBadgeProps,
  type UiButtonProps,
  type UiChoiceMenuOption,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  readonly id: string;
  readonly at: string;
  readonly level: LogLevel;
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
}

const levels = (): readonly UiChoiceMenuOption[] => [
  { value: "", label: t("all-levels") },
  { value: "debug", label: t("debug") },
  { value: "info", label: t("info") },
  { value: "warn", label: t("warn") },
  { value: "error", label: t("error") },
];

function stringField(row: object, key: "detail" | "id" | "at" | "source" | "level", fallback: string): string {
  const value = record(row)?.[key];
  return typeof value === "string" ? value : fallback;
}

function parseLevel(level: string): LogLevel {
  return level === "debug" || level === "warn" || level === "error" ? level : "info";
}

function parseEntry(raw: object, idx: number): LogEntry | undefined {
  const row = record(raw);
  if (!row || typeof row.message !== "string") return undefined;
  const detail = stringField(row, "detail", "");
  return {
    id: stringField(row, "id", String(idx)),
    at: stringField(row, "at", ""),
    level: parseLevel(stringField(row, "level", "info")),
    source: stringField(row, "source", "log"),
    message: row.message,
    ...(detail ? { detail } : {}),
  };
}

function readEntries(context: UiReactComponentProps["context"]): readonly LogEntry[] {
  const data = record(context.data);
  const raw = context.props?.entries ?? data?.entries ?? data?.items ?? context.data;
  return Array.isArray(raw) ? raw.map(parseEntry).filter((entry): entry is LogEntry => entry !== undefined) : [];
}

function LogEntryDetail({
  context,
  detail,
}: {
  readonly context: UiComponentContext;
  readonly detail: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div>
      <Button
        type="button"
        variant="link"
        size="content"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        {t("detail")}
      </Button>
      {open ? (
        <pre className="mt-1 overflow-x-auto rounded-[var(--radius-code)] bg-[var(--surface-code)] p-2 font-mono text-code text-ink">
          {detail}
        </pre>
      ) : null}
    </div>
  );
}

function LogViewerEntry({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: LogEntry;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="group rounded-[var(--radius-row)] border border-line bg-[var(--surface-card)] px-3 py-2">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="outline">{t(entry.level)}</Badge>
          <span className="text-meta text-muted">{entry.source}</span>
          {entry.at ? <span className="font-mono text-meta tabular-nums text-muted">{entry.at}</span> : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            copyValue={[entry.at, entry.level, entry.source, entry.message, entry.detail].filter(Boolean).join(" ")}
            aria-label={t("copy-entry")}
          />
        </div>
        <span className="text-small text-ink">{entry.message}</span>
        {entry.detail ? <LogEntryDetail context={context} detail={entry.detail} /> : null}
      </div>
    </div>
  );
}

function LogFeed({ context }: UiReactComponentProps): ReactElement {
  const entries = readEntries(context);
  const [level, setLevel] = useState("");
  const [query, setQuery] = useState("");
  const Input = context.component<UiInputProps>("ui.input");
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const needle = query.trim().toLowerCase();
  const visible = entries.filter((entry) => {
    if (level && entry.level !== level) return false;
    return !needle || `${entry.source} ${entry.message} ${entry.detail ?? ""}`.toLowerCase().includes(needle);
  });

  return (
    <div className="ui-log-viewer flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label={t("search")}
          placeholder={t("search")}
          className="w-full sm:w-[280px] md:w-[320px]"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <ChoiceMenu label={t("level")} value={level} options={levels()} onChange={setLevel} />
      </div>
      {visible.length ? (
        visible.map((entry) => <LogViewerEntry key={entry.id} context={context} entry={entry} />)
      ) : (
        <p className="m-0 text-small text-muted">{t("no-log-entries")}</p>
      )}
    </div>
  );
}

export default function LogViewerComponent({ context }: UiReactComponentProps): ReactElement {
  const notice = context.props?.unavailableNotice;
  if (typeof notice === "string") {
    return (
      <p className="m-0 text-small text-muted" role="status">
        {notice}
      </p>
    );
  }
  return <LogFeed context={context} />;
}
