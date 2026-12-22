import { useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { loadStatement, readSource, sources, str, type Source, type Statement } from "./data.ts";
import { Excerpt } from "./excerpt.tsx";
import { t } from "./messages.ts";

type OpenSource = Extract<Source, { restricted: false }>;
const label = {
  acceptance: () => t("acceptance"),
  availability: () => t("availability"),
  support: () => t("support"),
  freshness: () => t("freshness"),
  language: () => t("language"),
  version: () => t("version"),
  author: () => t("author"),
  path: () => t("path"),
  lineStart: () => t("lineStart"),
  lineEnd: () => t("lineEnd"),
  commitSha: () => t("commitSha"),
  verifiedAt: () => t("verifiedAt"),
  digest: () => t("digest"),
  note: () => t("note"),
};
const statusLabels = new Map<string, () => string>([
  ["proposed", () => t("value-proposed")],
  ["accepted", () => t("value-accepted")],
  ["rejected", () => t("value-rejected")],
  ["needs-review", () => t("value-needs-review")],
  ["available", () => t("value-available")],
  ["changed", () => t("value-changed")],
  ["unavailable", () => t("value-unavailable")],
  ["missing", () => t("value-missing")],
  ["supported", () => t("value-supported")],
  ["unsupported", () => t("value-unsupported")],
  ["unknown", () => t("value-unknown")],
  ["unverified", () => t("value-unverified")],
  ["orphan", () => t("value-orphan")],
  ["fresh", () => t("value-fresh")],
  ["stale", () => t("value-stale")],
]);
function statusItems({ entity }: Statement) {
  return (["acceptance", "availability", "support", "freshness"] as const).map((id) => {
    const value = statusLabels.get(String(entity[id]))?.() ?? t("not-recorded");
    const reason = id === "freshness" ? str(entity.staleReason) : undefined;
    return { id, label: label[id](), value: reason ? `${value} — ${reason}` : value };
  });
}
function metaItems({ entity }: Statement) {
  return [
    { id: "location", label: t("location"), value: [entity.page, entity.name].map(str).filter(Boolean).join(" / ") },
    ...(["language", "version", "author"] as const).map((id) => ({
      id,
      label: label[id](),
      value: typeof entity[id] === "number" ? String(entity[id]) : (str(entity[id]) ?? t("not-recorded")),
    })),
  ];
}

type StatementProps = {
  context: UiComponentContext;
  row: Statement;
  onSource: (open: { source: OpenSource; trigger: HTMLElement }) => void;
};
export function StatementDetails(props: StatementProps): ReactElement {
  const { context, row } = props;
  const [detail, setDetail] = useState<Statement | null>();
  useEffect(() => {
    let live = true;
    void loadStatement(context, row.id).then((next) => {
      if (live) setDetail(next);
    });
    return () => {
      live = false;
    };
  }, [context.operations, context.invoke, context.signal, row.id]);
  const List = context.component("ui.definition-list");
  return (
    <>
      <p className="text-body">{row.text}</p>
      <List items={[...statusItems(row), ...metaItems(row)]} />
      <h3 className="m-0 text-[length:var(--fs-h3)] font-semibold leading-[var(--fs-h3-line)] text-ink">
        {t("grounds")}
      </h3>
      <p className="text-small text-muted">{t("recorded-check")}</p>
      {detail ? (
        <Grounds {...props} row={detail} />
      ) : (
        <p>{detail === undefined ? t("loading") : t("grounds-unavailable")}</p>
      )}
    </>
  );
}
function Grounds({ context, row, onSource }: StatementProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const links = sources(row);
  return (
    <>
      {links.length ? (
        <ul className="m-0 list-none p-0">
          {links.map((link, index) => (
            <li key={index} className="py-1">
              {link.restricted ? (
                <span>{t("restricted")}</span>
              ) : (
                <SourceButton Button={Button} source={link} index={index} onSource={onSource} />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t("no-grounds")}</p>
      )}
    </>
  );
}

function SourceButton({
  Button,
  source,
  index,
  onSource,
}: {
  Button: React.ComponentType<UiButtonProps>;
  source: OpenSource;
  index: number;
  onSource: StatementProps["onSource"];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Button
      ref={trigger}
      variant="link"
      size="content"
      onClick={() => {
        if (trigger.current) onSource({ source, trigger: trigger.current });
      }}
    >
      {str(source.evidence?.path) ?? t("source-number", { number: index + 1 })}
    </Button>
  );
}

function coordinates(source: OpenSource) {
  const evidence = source.evidence;
  const fields = ["path", "lineStart", "lineEnd", "commitSha", "digest", "verifiedAt"] as const;
  return [...fields.map((id) => ({ id, value: evidence?.[id] })), { id: "note" as const, value: source.note }]
    .filter(({ value }) => typeof value === "number" || str(value))
    .map(({ id, value }) => ({ id, label: label[id](), value: String(value) }));
}

export function SourceDetails({ context, source }: { context: UiComponentContext; source: OpenSource }): ReactElement {
  const [target, setTarget] = useState<Awaited<ReturnType<typeof readSource>>>();
  const List = context.component("ui.definition-list");
  useEffect(() => {
    let active = true;
    void readSource(context, source.target).then((next) => {
      if (active) setTarget(next);
    });
    return () => {
      active = false;
    };
  }, [context.operations, context.invoke, context.signal, source]);
  return (
    <>
      <List items={coordinates(source)} />
      <Excerpt context={context} source={source} />
      {target ? (
        <a
          className="text-small text-ink underline underline-offset-2 hover:opacity-80"
          href={hashHref("collection", target.operation, source.target)}
        >
          {t("open-source", { title: target.title })}
        </a>
      ) : null}
    </>
  );
}
