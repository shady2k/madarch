import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  createRequestId,
  record,
  targetHref,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiObjectModel,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { readableRelationTarget } from "./relations.ts";
import { t } from "./messages.ts";

export interface FragmentAddress {
  readonly field: string;
  readonly step?: string;
  readonly fragmentId?: string;
  readonly order?: number;
  readonly text?: string;
  readonly label?: string;
}

const isAbsent = (value: unknown) => value === undefined || value === null;
const nonBlank = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function matchFragmentId(storedId: unknown, wanted: string | undefined, field: string): boolean {
  if (wanted === undefined) return storedId === undefined;
  return storedId === undefined ? wanted === field : storedId === wanted;
}

const storedFragmentId = (statement: Record<string, unknown>) =>
  statement.fragmentId ?? statement.fragmentStepId ?? undefined;
const matchesAddress = (row: Record<string, unknown>, stmt: Record<string, unknown>, addr: FragmentAddress) =>
  (stmt.fragmentField ?? row.blockId) === addr.field &&
  matchFragmentId(storedFragmentId(stmt), addr.fragmentId ?? addr.step, addr.field);

function matches(raw: unknown, address?: FragmentAddress): boolean {
  const row = record(raw);
  const statement = record(row?.statement);
  if (!row || !statement) return false;
  if (!address) return isAbsent(statement.fragmentField) && storedFragmentId(statement) === undefined;
  return matchesAddress(row, statement, address);
}

function safeHttpUrl(raw: unknown): string | undefined {
  if (!nonBlank(raw)) return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function formatEvidencePath(evidence: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof evidence.path !== "string") return undefined;
  if (typeof evidence.lineStart !== "number") return evidence.path;
  const start = `${evidence.path}:${String(evidence.lineStart)}`;
  return typeof evidence.lineEnd === "number" && evidence.lineEnd !== evidence.lineStart
    ? `${start}–${String(evidence.lineEnd)}`
    : start;
}

const fallbackSourceLabel = (g?: Record<string, unknown>) =>
  nonBlank(g?.targetLabel) ? g.targetLabel : nonBlank(g?.toId) ? g.toId : undefined;

function sourceLabel(ground: unknown): string | undefined {
  const g = record(ground);
  const evidence = record(g?.evidence);
  return (evidence ? formatEvidencePath(evidence) : undefined) ?? safeHttpUrl(evidence?.url) ?? fallbackSourceLabel(g);
}

interface FragmentSource {
  readonly label: string;
  readonly targetId?: string;
  readonly url?: string;
  readonly quote?: string;
  readonly excerpt?: { path: string; commitSha: string; sourceId: string; statementId: string };
}

const citationStatementId = (row: unknown) => record(record(row)?.statement)?.id;

function buildExcerpt(evidence: Readonly<Record<string, unknown>> | undefined, targetId: string, row: unknown) {
  const statementId = citationStatementId(row);
  if (typeof evidence?.path !== "string" || typeof evidence.commitSha !== "string" || typeof statementId !== "string") {
    return undefined;
  }
  return { path: evidence.path, commitSha: evidence.commitSha, sourceId: targetId, statementId };
}

function baseSourceFields(
  ground: Record<string, unknown> | undefined,
  evidence: Record<string, unknown> | undefined,
  label: string,
) {
  const targetId = typeof ground?.toId === "string" ? ground.toId : undefined;
  const quote = nonBlank(evidence?.quote) ? evidence.quote : undefined;
  return { label, ...(targetId ? { targetId } : {}), ...(quote ? { quote } : {}) };
}

function describeSource(raw: unknown, row: unknown, label: string): FragmentSource {
  const ground = record(raw);
  const evidence = record(ground?.evidence);
  const base = baseSourceFields(ground, evidence, label);
  const url = safeHttpUrl(evidence?.url);
  if (url) return { ...base, url };
  const excerpt = base.targetId ? buildExcerpt(evidence, base.targetId, row) : undefined;
  return excerpt ? { ...base, excerpt } : base;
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

type VerificationStatus = "verified" | "grounded" | "needs-review" | "ungrounded";

function matchingStatements(rows: readonly unknown[], address: FragmentAddress): readonly Record<string, unknown>[] {
  return rows.flatMap((raw) => {
    if (!matches(raw, address)) return [];
    const stmt = record(record(raw)?.statement);
    return stmt ? [stmt] : [];
  });
}

const isStaleStatement = (s: Record<string, unknown>) =>
  s.acceptance === "needs-review" || s.freshness === "stale" || s.acceptance === "rejected";

const matchesOrUnset = (stored: unknown, expected: string): boolean => !nonBlank(stored) || stored === expected;

function bindingMatchesPair(
  s: Record<string, unknown>,
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
): boolean {
  const b = record(s.ownerApprovalBinding);
  if (!b) return true;
  const wantedId = address.fragmentId ?? address.step ?? address.field;
  return (
    matchesOrUnset(b.entityId, ownerRef.id) &&
    matchesOrUnset(b.fragmentField, address.field) &&
    matchesOrUnset(b.fragmentId, wantedId) &&
    typeof b.sourceId === "string" &&
    sources.some((src) => src.targetId === b.sourceId)
  );
}

const isVerifiedStatement = (
  s: Record<string, unknown>,
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
) =>
  s.acceptance === "accepted" &&
  s.ownerApproved === true &&
  s.freshness === "fresh" &&
  bindingMatchesPair(s, ownerRef, address, sources);

function verificationStatus(
  rows: readonly unknown[],
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
): { readonly status: VerificationStatus; readonly statement?: Record<string, unknown> } {
  const statement = matchingStatements(rows, address)[0];
  if (!statement || !sources.length) return { status: "ungrounded" };
  if (isStaleStatement(statement)) return { status: "needs-review", statement };
  if (isVerifiedStatement(statement, ownerRef, address, sources)) return { status: "verified", statement };
  if (statement.acceptance === "accepted") return { status: "needs-review", statement };
  return { status: "grounded", statement };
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

const canLoadExcerpt = (context: UiComponentContext, source: FragmentSource) =>
  Boolean(
    source.excerpt &&
    context.hasReactComponent?.("ui.file-card") &&
    context.operations.some(({ name }) => name === "source.excerpt"),
  );

function SourceWithQuote({
  context,
  label,
  href,
  quote,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly href?: string | undefined;
  readonly quote?: string | undefined;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-1">
      {href ? (
        <Button variant="link" size="content" href={href}>
          {label}
        </Button>
      ) : (
        <span>{label}</span>
      )}
      {quote ? <p className="m-0 text-small text-muted">{quote}</p> : null}
    </div>
  );
}

function SourceLink({ context, source }: { readonly context: UiComponentContext; readonly source: FragmentSource }) {
  if (source.url)
    return <SourceWithQuote context={context} label={source.label} href={source.url} quote={source.quote} />;
  if (canLoadExcerpt(context, source)) return <CitationExcerpt context={context} source={source} />;
  const ref = source.targetId ? readableRelationTarget(context.operations, source.targetId) : undefined;
  const href = ref ? targetHref({ kind: "object", ref }) : undefined;
  return <SourceWithQuote context={context} label={source.label} href={href} quote={source.quote} />;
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
}) {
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
  if (!collapsible && !context.hasReactComponent?.("ui.disclosure")) return body;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={label} collapsible={collapsible} defaultOpen>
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
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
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
    <Disclosure appearance="plain" label={t("fragment-references")} collapsible={false}>
      <div className="flex flex-col gap-2">
        {links.length ? list(links.filter((link) => !link.role)) : t("no-fragment-references")}
        {roles.length ? (
          <Disclosure appearance="plain" label={t("fragment-all-roles")} collapsible={false}>
            {list(roles)}
          </Disclosure>
        ) : null}
      </div>
    </Disclosure>
  );
}

function StatusBadge({
  context,
  status,
}: {
  readonly context: UiComponentContext;
  readonly status: VerificationStatus;
}) {
  const text =
    status === "verified"
      ? t("fragment-status-verified")
      : status === "grounded"
        ? t("fragment-status-grounded")
        : status === "needs-review"
          ? t("fragment-status-needs-review")
          : t("fragment-status-ungrounded");
  const variant: NonNullable<UiBadgeProps["variant"]> =
    status === "verified" ? "neutral" : status === "needs-review" ? "attention" : "outline";
  if (context.hasReactComponent?.("ui.badge") === false) return <span>{text}</span>;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant={variant} status wrap>
      {text}
    </Badge>
  );
}

function ApproveError({
  context,
  error,
}: {
  readonly context: UiComponentContext;
  readonly error?: string | undefined;
}) {
  if (!error) return null;
  if (context.hasReactComponent?.("ui.alert") === false) return <p>{error}</p>;
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{error}</Alert>;
}

function useApproveAction(context: UiComponentContext, stmtId: string, version: number, onChanged?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const approve = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const payload = {
        id: stmtId,
        expectedVersion: version,
        patch: { acceptance: "accepted" },
        requestId: createRequestId(),
      };
      const result = record(await context.invoke("statement.update", payload, context.signal));
      if (result?.outcome === "committed") onChanged?.();
      else setError(t("fragment-approve-failed"));
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "";
      setError(
        /interactive|forbidden|agent/i.test(msg) ? t("fragment-approve-forbidden") : t("fragment-approve-failed"),
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, approve };
}

function ApproveButton({
  context,
  stmtId,
  version,
  onChanged,
}: {
  readonly context: UiComponentContext;
  readonly stmtId: string;
  readonly version: number;
  readonly onChanged?: (() => void) | undefined;
}) {
  const { busy, error, approve } = useApproveAction(context, stmtId, version, onChanged);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          void approve();
        }}
      >
        {t("fragment-approve")}
      </Button>
      <ApproveError context={context} error={error} />
    </div>
  );
}

function ApprovalControl({
  context,
  status,
  statement,
  onChanged,
}: {
  readonly context: UiComponentContext;
  readonly status: VerificationStatus;
  readonly statement?: Record<string, unknown> | undefined;
  readonly onChanged?: (() => void) | undefined;
}) {
  const canUpdate = context.operations.some((op) => op.name === "statement.update");
  if (!statement || status === "verified" || status === "ungrounded" || !canUpdate) return null;
  if (typeof statement.id !== "string" || typeof statement.version !== "number") return null;
  return <ApproveButton context={context} stmtId={statement.id} version={statement.version} onChanged={onChanged} />;
}

function FragmentText({ context, text }: { readonly context: UiComponentContext; readonly text?: string | undefined }) {
  if (!text) return null;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={t("fragment-text")} collapsible={false}>
      <p className="m-0 text-small text-ink">{text}</p>
    </Disclosure>
  );
}

const inspectorHeading = (address: FragmentAddress) =>
  address.step && address.order
    ? t("step-inspector", { order: String(address.order) })
    : (address.label ?? t("fragment-inspector-title"));

type FragmentInspectorProps = {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly address: FragmentAddress;
  readonly onBack: () => void;
  readonly onChanged?: (() => void) | undefined;
};

export function FragmentInspector({
  context,
  model,
  address,
  onBack,
  onChanged,
}: FragmentInspectorProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const backButton = useRef<HTMLButtonElement>(null);
  const rows = model.fragmentStatements ?? [];
  const sources = fragmentSources(rows, address);
  const { status, statement } = verificationStatus(rows, model.ref, address, sources);
  useEffect(() => {
    if (!window.matchMedia("(width < 741px)").matches) return;
    backButton.current?.focus({ preventScroll: true });
    backButton.current?.scrollIntoView({ block: "start" });
  }, [address]);
  return (
    <section data-region="fragment-inspector" className="flex flex-col gap-3">
      <Button ref={backButton} variant="ghost" onClick={onBack}>
        ← {t("all-card-relations")}
      </Button>
      <Header variant="section" title={inspectorHeading(address)} />
      <div className="flex flex-col items-start gap-2" data-verification-status={status}>
        <StatusBadge context={context} status={status} />
        <ApprovalControl context={context} status={status} statement={statement} onChanged={onChanged} />
      </div>
      <FragmentText context={context} text={address.text} />
      <FragmentEvidence context={context} sources={sources} collapsible={false} />
      <FragmentReferences context={context} model={model} address={address} />
    </section>
  );
}
