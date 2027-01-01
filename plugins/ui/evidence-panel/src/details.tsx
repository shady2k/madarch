import { useEffect, useRef, useState, type ReactElement } from "react";
import { objectHrefForOperation, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { loadStatement, readSource, sources, str, type Source, type Statement } from "./data.ts";
import { Excerpt } from "./excerpt.tsx";
import { localeOwner, ownerFieldLabel, ownerValueLabel, t, type Bindings, type LocaleOwner } from "./messages.ts";

type OpenSource = Extract<Source, { restricted: false }>;
const coordLabel = {
  path: () => t("path"),
  lineStart: () => t("lineStart"),
  lineEnd: () => t("lineEnd"),
  commitSha: () => t("commitSha"),
  verifiedAt: () => t("verifiedAt"),
  digest: () => t("digest"),
  note: () => t("note"),
};

function stmtItems({ entity }: Statement, b: Bindings | undefined, o: LocaleOwner | undefined) {
  const f = b?.fields;
  if (!f) return [];
  const status = (["acceptance", "availability", "support", "freshness"] as const).map((slot) => {
    const field = f[slot];
    const txt = typeof entity[field] === "number" ? String(entity[field]) : str(entity[field]);
    const val = txt ? (ownerValueLabel(o, field, txt) ?? txt) : t("not-recorded");
    const why = slot === "freshness" ? str(entity[f.staleReason]) : undefined;
    return { id: slot, label: ownerFieldLabel(o, field) ?? field, value: why ? `${val} — ${why}` : val };
  });
  const loc = [f.page, f.name]
    .map((k) => str(entity[k]))
    .filter(Boolean)
    .join(" / ");
  const meta = (["language", "version", "author"] as const).map((slot) => {
    const [field, raw] = [f[slot], entity[f[slot]]];
    const label = slot === "version" ? t("version") : (ownerFieldLabel(o, field) ?? field);
    return { id: slot, label, value: typeof raw === "number" ? String(raw) : (str(raw) ?? t("not-recorded")) };
  });
  return [...status, { id: "location", label: t("location"), value: loc }, ...meta];
}

type StatementProps = {
  context: UiComponentContext;
  bindings?: Bindings | undefined;
  row: Statement;
  onSource: (open: { source: OpenSource; trigger: HTMLElement }) => void;
};
export function StatementDetails(props: StatementProps): ReactElement {
  const { context, bindings, row } = props;
  const [detail, setDetail] = useState<Statement | null>();
  const owner = localeOwner(context, bindings);
  useEffect(() => {
    let live = true;
    void loadStatement(context, row.id, bindings).then((next) => {
      if (live) setDetail(next);
    });
    return () => {
      live = false;
    };
  }, [context.operations, context.invoke, context.signal, row.id, bindings]);
  const List = context.component("ui.definition-list");
  return (
    <>
      <p className="text-body">{row.text}</p>
      <List items={stmtItems(row, bindings, owner)} />
      <h3 className="m-0 text-h3 font-semibold leading-[var(--fs-h3-line)] text-ink">{t("grounds")}</h3>
      <p className="text-small text-muted">{t("recorded-check")}</p>
      {detail ? (
        <Grounds {...props} row={detail} />
      ) : detail === undefined ? (
        <span className="ui-visually-hidden">{t("loading")}</span>
      ) : (
        <p>{t("grounds-unavailable")}</p>
      )}
    </>
  );
}
function Grounds({ context, bindings, row, onSource }: StatementProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const links = sources(row, bindings?.relation);
  return links.length ? (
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
  );
}

function SourceButton(p: {
  Button: React.ComponentType<UiButtonProps>;
  source: OpenSource;
  index: number;
  onSource: StatementProps["onSource"];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const onClick = () => {
    if (trigger.current) p.onSource({ source: p.source, trigger: trigger.current });
  };
  return (
    <p.Button ref={trigger} variant="link" size="content" onClick={onClick}>
      {str(p.source.evidence?.path) ?? t("source-number", { number: p.index + 1 })}
    </p.Button>
  );
}

function coordinates(source: OpenSource) {
  const evidence = source.evidence;
  const fields = ["path", "lineStart", "lineEnd", "commitSha", "digest", "verifiedAt"] as const;
  return [...fields.map((id) => ({ id, value: evidence?.[id] })), { id: "note" as const, value: source.note }]
    .filter(({ value }) => typeof value === "number" || str(value))
    .map(({ id, value }) => ({ id, label: coordLabel[id](), value: String(value) }));
}

export function SourceDetails({
  context,
  bindings,
  source,
}: {
  context: UiComponentContext;
  bindings?: Bindings | undefined;
  source: OpenSource;
}): ReactElement {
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
  const href = target ? objectHrefForOperation(context.operations, target.operation, source.target) : undefined;
  return (
    <>
      <List items={coordinates(source)} />
      <Excerpt context={context} source={source} bindings={bindings} />
      {target && href ? (
        <a className="text-small text-ink underline underline-offset-2 hover:opacity-80" href={href}>
          {t("open-source", { title: target.title })}
        </a>
      ) : null}
    </>
  );
}
