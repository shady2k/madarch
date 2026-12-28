import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  record,
  targetHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiFieldHeadingProps,
  type UiPageHeaderProps,
  type UiObjectModel,
} from "@madarch/contract-ui";
import { readableRelationTarget } from "./relations.ts";
import { t } from "./messages.ts";

export interface FragmentAddress {
  readonly field: string;
  readonly step?: string;
  readonly order?: number;
}

const isAbsent = (value: unknown) => value === undefined || value === null;

function matches(raw: unknown, address?: FragmentAddress): boolean {
  const row = record(raw);
  if (!row) return false;
  const statement = record(row.statement);
  if (!statement) return false;
  const field = statement.fragmentField;
  const step = statement.fragmentStepId ?? undefined;
  return address
    ? (field ?? row.blockId) === address.field && step === address.step
    : isAbsent(field) && step === undefined;
}

function sourceLabel(ground: unknown): string | undefined {
  const evidence = record(record(ground)?.evidence);
  if (typeof evidence?.path !== "string") return undefined;
  if (typeof evidence.lineStart !== "number") return evidence.path;
  const start = `${evidence.path}:${String(evidence.lineStart)}`;
  return typeof evidence.lineEnd === "number" && evidence.lineEnd !== evidence.lineStart
    ? `${start}–${String(evidence.lineEnd)}`
    : start;
}

interface FragmentSource {
  readonly label: string;
  readonly targetId?: string;
  readonly excerpt?: { path: string; commitSha: string; sourceId: string; statementId: string };
}

const citationStatementId = (row: unknown) => record(record(row)?.statement)?.id;

function describeSource(raw: unknown, row: unknown, label: string): FragmentSource {
  const ground = record(raw);
  const evidence = record(ground?.evidence);
  const targetId = ground?.toId;
  const statementId = citationStatementId(row);
  if (typeof targetId !== "string") return { label };
  const { path, commitSha } = evidence ?? {};
  if (typeof path !== "string" || typeof commitSha !== "string" || typeof statementId !== "string")
    return { label, targetId };
  return { label, targetId, excerpt: { path, commitSha, sourceId: targetId, statementId } };
}

function fragmentSources(rows: readonly unknown[], address?: FragmentAddress): FragmentSource[] {
  const sources = new Map<string, FragmentSource>();
  for (const row of rows) {
    if (!matches(row, address)) continue;
    const grounds = record(row)?.grounds;
    if (!Array.isArray(grounds)) continue;
    for (const ground of grounds as readonly unknown[]) {
      const label = sourceLabel(ground);
      if (!label) continue;
      const source = describeSource(ground, row, label);
      sources.set(JSON.stringify(source), source);
    }
  }
  return [...sources.values()];
}

function CitationExcerpt({
  context,
  source,
}: {
  readonly context: UiComponentContext;
  readonly source: FragmentSource;
}) {
  const [content, setContent] = useState<string>();
  const Button = context.component<UiButtonProps>("ui.button");
  const File = context.component("ui.file-card");
  const open = async () => {
    const result = record(await context.invoke("source.excerpt", source.excerpt, context.signal).catch(() => null));
    setContent(typeof result?.content === "string" ? result.content : "");
  };
  return (
    <>
      <Button
        variant="link"
        size="content"
        onClick={() => {
          void open();
        }}
      >
        {source.label}
      </Button>
      {content ? <File path={source.label} content={content} /> : content === "" ? t("no-fragment-evidence") : null}
    </>
  );
}

function SourceLink({ context, source }: { readonly context: UiComponentContext; readonly source: FragmentSource }) {
  if (
    source.excerpt &&
    context.hasReactComponent?.("ui.file-card") &&
    context.operations.some(({ name }) => name === "source.excerpt")
  ) {
    return <CitationExcerpt context={context} source={source} />;
  }
  const ref = source.targetId ? readableRelationTarget(context.operations, source.targetId) : undefined;
  if (!ref) return <>{source.label}</>;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button variant="link" size="content" href={targetHref({ kind: "object", ref })}>
      {source.label}
    </Button>
  );
}

function InspectorSection({
  context,
  label,
  children,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly children: ReactElement | string;
}): ReactElement {
  const heading = context.hasReactComponent?.("ui.field-heading") ? (
    (() => {
      const FieldHeading = context.component<UiFieldHeadingProps>("ui.field-heading");
      return <FieldHeading label={label} />;
    })()
  ) : (
    <h3 className="m-0 text-small font-medium text-ink">{label}</h3>
  );
  return (
    <section className="flex flex-col gap-1.5 border-b border-line py-2 text-ink">
      {heading}
      <div className="min-w-0 text-small text-secondary">{children}</div>
    </section>
  );
}

function FragmentEvidence({
  context,
  sources,
  label = t("fragment-evidence"),
  collapsible = true,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly FragmentSource[];
  readonly label?: string;
  readonly collapsible?: boolean;
}): ReactElement {
  const body = sources.length ? (
    <ul>
      {sources.map((source) => (
        <li key={JSON.stringify(source)}>
          <SourceLink context={context} source={source} />
        </li>
      ))}
    </ul>
  ) : (
    t("no-fragment-evidence")
  );
  if (!collapsible) {
    return (
      <InspectorSection context={context} label={label}>
        {body}
      </InspectorSection>
    );
  }
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={label} defaultOpen>
      {body}
    </Disclosure>
  );
}

export function CardEvidence({
  context,
  model,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
}): ReactElement | null {
  const sources = fragmentSources(model.fragmentStatements ?? []);
  return sources.length ? <FragmentEvidence context={context} sources={sources} label={t("card-sources")} /> : null;
}

function parseReference(raw: unknown) {
  const link = record(raw);
  const ref = record(link?.ref);
  if (typeof ref?.entityKind !== "string" || typeof ref.id !== "string" || typeof link?.label !== "string") return;
  return {
    href: targetHref({ kind: "object", ref: { entityKind: ref.entityKind, id: ref.id } }),
    label: link.label,
    description: typeof link.description === "string" ? link.description : undefined,
    role: link.role === true,
  };
}

function fragmentReferences(rows: readonly unknown[], address: FragmentAddress) {
  const links = new Map<string, NonNullable<ReturnType<typeof parseReference>>>();
  for (const row of rows) {
    if (!matches(row, address)) continue;
    const references = record(row)?.references;
    if (!Array.isArray(references)) continue;
    for (const raw of references as readonly unknown[]) {
      const link = parseReference(raw);
      if (link) links.set(link.href, link);
    }
  }
  return [...links.values()];
}

function FragmentReferences({
  context,
  model,
  address,
}: {
  context: UiComponentContext;
  model: UiObjectModel;
  address: FragmentAddress;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const links = fragmentReferences(model.fragmentStatements ?? [], address);
  const roles = links.filter((link) => link.role);
  const list = (items: typeof links) => (
    <ul>
      {items.map(({ href, label, description }) => (
        <li key={href}>
          <Button variant="link" size="content" href={href}>
            {label}
          </Button>
          {description ? <p>{description}</p> : null}
        </li>
      ))}
    </ul>
  );
  return (
    <InspectorSection context={context} label={t("fragment-references")}>
      <div className="flex flex-col gap-2">
        {links.length ? list(links.filter((link) => !link.role)) : t("no-fragment-references")}
        {roles.length ? (
          <div className="flex flex-col gap-1">
            <span className="text-meta font-medium text-muted">{t("fragment-all-roles")}</span>
            {list(roles)}
          </div>
        ) : null}
      </div>
    </InspectorSection>
  );
}

export function FragmentInspector({
  context,
  model,
  address,
  onBack,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly address: FragmentAddress;
  readonly onBack: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (window.matchMedia("(width < 741px)").matches) {
      backButton.current?.focus({ preventScroll: true });
      backButton.current?.scrollIntoView({ block: "start" });
    }
  }, [address]);
  return (
    <section data-region="fragment-inspector" className="flex flex-col gap-3">
      <Button ref={backButton} variant="ghost" onClick={onBack}>
        ← {t("all-card-relations")}
      </Button>
      {address.order ? (
        <Header variant="section" title={t("step-inspector", { order: String(address.order) })} />
      ) : null}
      <FragmentEvidence
        context={context}
        sources={fragmentSources(model.fragmentStatements ?? [], address)}
        collapsible={false}
      />
      <FragmentReferences context={context} model={model} address={address} />
    </section>
  );
}
