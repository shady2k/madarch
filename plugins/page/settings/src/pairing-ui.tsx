import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  staticCollection,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiDialogProps,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiIconProps,
  type UiInputProps,
  type UiPageHeaderProps,
  type UiStackProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { PairingFlow } from "./pairing-flow.ts";
import {
  formatLastUsed,
  originOf,
  pairingActionLabel,
  pairingClientNew,
  pairingClientType,
  type PairingChannel,
  type PairingClient,
  type PairingState,
} from "./pairing-model.ts";
import { hasOperation } from "./pairing-ops.ts";

export function PairingStepCards({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Stack = context.component<UiStackProps>("ui.stack");
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const steps = [
    { number: "01", title: t("pairing-step-1-title"), desc: t("pairing-step-1-desc") },
    { number: "02", title: t("pairing-step-2-title"), desc: t("pairing-step-2-desc") },
    { number: "03", title: t("pairing-step-3-title"), desc: t("pairing-step-3-desc") },
  ] as const;
  return (
    <Stack layout="stepCards" aria-label={t("pairing-steps-label")} data-testid="pairing-step-cards">
      {steps.map((step) => (
        <Card
          key={step.number}
          variant="tile"
          className="h-full"
          content={
            <div className="flex min-w-0 flex-col gap-1.5 px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="neutral">{step.number}</Badge>
                <span className="min-w-0 text-small font-medium text-ink">{step.title}</span>
              </div>
              <p className="m-0 text-small text-secondary">{step.desc}</p>
            </div>
          }
        />
      ))}
    </Stack>
  );
}

function CopyCommand({
  context,
  command,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly command: string;
  readonly testId: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Card = context.component("ui.card");
  return (
    <Card
      variant="tile"
      content={
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-1" data-testid={testId}>
          <code className="min-w-0 break-all font-mono text-small text-ink">{command}</code>
          <Button type="button" variant="outline" size="sm" copyValue={command} className="shrink-0">
            {t("pairing-copy")}
          </Button>
        </div>
      }
    />
  );
}

function OriginRow({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Card = context.component("ui.card");
  return (
    <Card
      variant="tile"
      content={
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-1">
          <code className="min-w-0 break-all font-mono text-small text-ink" data-testid="pairing-origin">
            {origin || "—"}
          </code>
          {origin ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              copyValue={origin}
              className="shrink-0"
              data-testid="pairing-origin-copy"
            >
              {t("pairing-copy")}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

type RemoteMcpState =
  | { readonly status: "checking" }
  | { readonly status: "available"; readonly endpoint: string }
  | { readonly status: "unavailable" };

function oauthMetadataUrlOf(origin: string): string | undefined {
  if (!origin) return undefined;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" ? `${url.origin}/.well-known/oauth-protected-resource` : undefined;
  } catch {
    return undefined;
  }
}

function resourceEndpointOf(data: object | undefined): string | undefined {
  const resource = textValue(data, "resource");
  if (!resource) return undefined;
  try {
    const url = new URL(resource);
    return url.protocol === "https:" ? resource : undefined;
  } catch {
    return undefined;
  }
}

const PAIRING_METADATA_OPERATION = "pairing.oauth-protected-resource";

async function probeRemoteMcp(invoke: UiComponentContext["invoke"], signal: AbortSignal): Promise<RemoteMcpState> {
  try {
    const endpoint = resourceEndpointOf(record(await invoke(PAIRING_METADATA_OPERATION, {}, signal)));
    return endpoint ? { status: "available", endpoint } : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

function subscribeVisibilityReprobe(onReprobe: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onFocus = () => {
    onReprobe();
  };
  const onVisibility = () => {
    if (typeof document === "undefined" || document.visibilityState === "visible") onReprobe();
  };
  window.addEventListener("focus", onFocus);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  return () => {
    window.removeEventListener("focus", onFocus);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}

function useRemoteMcpState(context: UiComponentContext, origin: string): RemoteMcpState | undefined {
  const metadataUrl = oauthMetadataUrlOf(origin);
  const workspaceId = context.navigation?.workspaceId;
  const operations = context.operations;
  const invoke = context.invoke;
  const [state, setState] = useState<RemoteMcpState | undefined>(() =>
    metadataUrl ? { status: "checking" } : undefined,
  );
  useEffect(() => {
    if (!metadataUrl) {
      setState(undefined);
      return undefined;
    }
    let active = true;
    let controller: AbortController | undefined;
    const runProbe = (resetToChecking: boolean) => {
      controller?.abort();
      const nextController = new AbortController();
      controller = nextController;
      if (resetToChecking) setState({ status: "checking" });
      void probeRemoteMcp(invoke, nextController.signal).then((next) => {
        if (active && !nextController.signal.aborted) setState(next);
      });
    };
    runProbe(true);
    const unsubscribe = subscribeVisibilityReprobe(() => {
      runProbe(false);
    });
    return () => {
      active = false;
      unsubscribe();
      controller?.abort();
    };
  }, [invoke, metadataUrl, operations, workspaceId]);
  return metadataUrl ? (state ?? { status: "checking" }) : undefined;
}

function McpStdioCard({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const suffix = origin ? ` --api-url ${origin}` : "";
  return (
    <Card
      variant="soft"
      content={
        <div className="flex min-w-0 flex-col gap-2.5" data-testid="pairing-mcp-stdio">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-small font-medium text-ink">{t("pairing-mcp-stdio-title")}</span>
            <Badge variant="code">stdio</Badge>
          </div>
          <p className="m-0 text-small text-secondary">{t("pairing-mcp-stdio-desc")}</p>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-small text-muted">{t("pairing-mcp-stdio-step-pair")}</span>
            <CopyCommand context={context} command={`madarch connect-mcp${suffix}`} testId="pairing-command-mcp-0" />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-small text-muted">{t("pairing-mcp-stdio-step-run")}</span>
            <CopyCommand context={context} command={`madarch mcp${suffix}`} testId="pairing-command-mcp-1" />
          </div>
        </div>
      }
    />
  );
}

function oauthBadge(state: RemoteMcpState | undefined): {
  readonly variant: "neutral" | "attention";
  readonly label: string;
} {
  if (!state) return { variant: "attention", label: t("pairing-mcp-oauth-https-required") };
  if (state.status === "unavailable") return { variant: "attention", label: t("pairing-mcp-oauth-unavailable") };
  return { variant: "neutral", label: "OAuth 2.1" };
}

function McpOAuthBody({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: RemoteMcpState | undefined;
}): ReactElement {
  if (!state) {
    return (
      <p className="m-0 text-small text-muted" data-testid="pairing-mcp-oauth-http-note">
        {t("pairing-mcp-oauth-http-note")}
      </p>
    );
  }
  if (state.status === "checking") {
    return (
      <p className="m-0 text-small text-muted" data-testid="pairing-mcp-oauth-checking">
        {t("pairing-mcp-oauth-checking")}
      </p>
    );
  }
  if (state.status === "unavailable") {
    return (
      <p className="m-0 text-small text-muted" data-testid="pairing-mcp-oauth-unavailable-note">
        {t("pairing-mcp-oauth-unavailable-note")}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-small text-muted">{t("pairing-mcp-oauth-endpoint")}</span>
      <CopyCommand context={context} command={state.endpoint} testId="pairing-mcp-oauth-endpoint" />
      <p className="m-0 text-small text-muted">{t("pairing-mcp-oauth-https-note")}</p>
    </div>
  );
}

function McpOAuthCard({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const state = useRemoteMcpState(context, origin);
  const badge = oauthBadge(state);
  return (
    <Card
      variant="soft"
      content={
        <div className="flex min-w-0 flex-col gap-2.5" data-testid="pairing-mcp-oauth">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-small font-medium text-ink">{t("pairing-mcp-oauth-title")}</span>
            <Badge variant={badge.variant}>{badge.label}</Badge>
          </div>
          <p className="m-0 text-small text-secondary">{t("pairing-mcp-oauth-desc")}</p>
          <McpOAuthBody context={context} state={state} />
        </div>
      }
    />
  );
}

export function PairingMcpGroups({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-3" role="group" aria-label={t("pairing-mcp-groups-label")}>
      <McpStdioCard context={context} origin={origin} />
      <McpOAuthCard context={context} origin={origin} />
    </div>
  );
}

export function PairingOrigin({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  return <OriginRow context={context} origin={origin} />;
}

export function PairingCliCommand({
  context,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly origin: string;
}): ReactElement {
  const suffix = origin ? ` --api-url ${origin}` : "";
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="pairing-command-row" data-channel="cli">
      <CopyCommand context={context} command={`madarch connect${suffix}`} testId="pairing-command-cli-0" />
      <p className="m-0 text-small text-muted" data-testid="pairing-cli-name-hint">
        {t("pairing-cli-name-hint")}
      </p>
    </div>
  );
}

export function PairingChannelSwitch({
  context,
  channel,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly onChange: (channel: PairingChannel) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("pairing-channel")}>
      {(["cli", "mcp"] as const).map((item) => (
        <Button
          key={item}
          type="button"
          variant={channel === item ? "default" : "outline"}
          size="sm"
          aria-pressed={channel === item}
          data-testid={`pairing-channel-${item}`}
          onClick={() => {
            onChange(item);
          }}
        >
          {t(item === "cli" ? "pairing-channel-cli" : "pairing-channel-mcp")}
        </Button>
      ))}
    </div>
  );
}

function PairingCodeField({
  context,
  code,
  error,
  onCode,
}: {
  readonly context: UiComponentContext;
  readonly code: string;
  readonly error: string | undefined;
  readonly onCode: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field
      label={t("pairing-code")}
      hint={t("pairing-code-hint")}
      {...(error ? { error } : {})}
      required
      className="min-w-0 max-w-[16rem] flex-1"
    >
      <Input
        value={code}
        placeholder={t("pairing-code-placeholder")}
        autoComplete="off"
        onChange={(event) => {
          onCode(event.target.value);
        }}
      />
    </Field>
  );
}

function PairingSubmit({
  context,
  label,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" size="field" className="whitespace-nowrap">
        {label}
      </Button>
    </Actions>
  );
}

export function PairingCodeForm({
  context,
  code,
  error,
  onCode,
  onSubmit,
}: {
  readonly context: UiComponentContext;
  readonly code: string;
  readonly error: string | undefined;
  readonly onCode: (value: string) => void;
  readonly onSubmit: () => void;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="pairing-confirm-section">
      <Header variant="section" title={t("pairing-confirm-request")} />
      <Form
        embedded
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Layout variant="inline">
          <PairingCodeField context={context} code={code} error={error} onCode={onCode} />
          <PairingSubmit context={context} label={t("pairing-continue")} />
        </Layout>
      </Form>
    </div>
  );
}

function textValue(input: object | undefined, key: string): string | undefined {
  const value = record(input)?.[key];
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

async function workspaceLabel(
  context: Pick<UiComponentContext, "invoke" | "operations" | "signal">,
  fallback: string,
): Promise<string> {
  if (!hasOperation({ operations: context.operations }, "workspace.current")) return fallback;
  try {
    const raw = await context.invoke("workspace.current", {}, context.signal);
    const workspace = record(record(raw)?.workspace);
    return textValue(workspace, "name") ?? textValue(workspace, "id") ?? fallback;
  } catch {
    return fallback;
  }
}

function useWorkspaceName(context: UiComponentContext, open: boolean): string {
  const [name, setName] = useState("");
  const { invoke, navigation, operations, signal } = context;
  const fallback = navigation?.workspaceId ?? "";
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    const load = async () => {
      const label = await workspaceLabel({ invoke, operations, signal }, fallback);
      if (active && !signal.aborted) setName(label);
    };
    void load();
    return () => {
      active = false;
    };
  }, [fallback, invoke, open, operations, signal]);
  return name;
}

function useRemaining(expiresAt: string | undefined): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!expiresAt) return undefined;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [expiresAt]);
  const expires = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(expires)) return "0:00";
  const total = Math.max(0, Math.ceil((expires - now) / 1000));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, "0")}`;
}

function operationTypes(context: UiComponentContext): readonly string[] {
  return [
    ...new Set(
      context.operations.flatMap((descriptor) =>
        descriptor.registeredEntityKind ? [descriptor.registeredEntityKind] : [],
      ),
    ),
  ];
}

function commandFor(channel: PairingChannel, origin: string): string {
  const command = channel === "cli" ? "madarch connect" : "madarch connect-mcp";
  return origin ? `${command} --api-url ${origin}` : command;
}

type ConsentBadgesProps = {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly code: string;
  readonly remaining: string;
  readonly onClose: () => void;
};
function ConsentBadges({ context, channel, code, remaining, onClose }: ConsentBadgesProps): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="code" data-testid="pairing-consent-channel">
        {channel === "cli" ? t("pairing-channel-cli") : t("pairing-channel-mcp")}
      </Badge>
      <Badge variant="neutral" data-testid="pairing-consent-code">
        <code className="font-mono" data-testid="pairing-confirm-code">
          {code}
        </code>
      </Badge>
      <Badge variant="attention" data-testid="pairing-consent-timer">
        <span data-testid="pairing-time-left">{t("pairing-time-left", { time: remaining })}</span>
      </Badge>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("pairing-close")}
        className="ml-auto"
        onClick={onClose}
      >
        ×
      </Button>
    </div>
  );
}

function ConsentNameField({
  context,
  flow,
  onName,
}: {
  readonly context: UiComponentContext;
  readonly flow: PairingFlow;
  readonly onName: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field
      label={t("pairing-name")}
      hint={t("pairing-name-hint")}
      {...(flow.nameError ? { error: flow.nameError } : {})}
      required
    >
      <Input
        value={flow.name}
        placeholder={t("pairing-name-placeholder")}
        autoComplete="off"
        disabled={flow.busy}
        data-testid="pairing-name-input"
        onChange={(event) => {
          onName(event.target.value);
        }}
      />
    </Field>
  );
}

function ConsentButtons({
  context,
  flow,
  onReject,
}: {
  readonly context: UiComponentContext;
  readonly flow: PairingFlow;
  readonly onReject: () => void;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions className="!flex-row !justify-start max-[560px]:!flex-col max-[560px]:!items-start">
      <Button type="submit" disabled={flow.busy} size="field" className="max-[560px]:!w-auto">
        {flow.busy ? t("pairing-busy") : t("pairing-approve")}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={flow.busy}
        size="field"
        className="max-[560px]:!w-auto"
        onClick={onReject}
      >
        {t("pairing-reject")}
      </Button>
    </Actions>
  );
}

type ConsentSummaryProps = {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly workspaceName: string;
};
function actionBadges(context: UiComponentContext, actions: readonly string[]) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-wrap gap-1.5">
      {actions.map((action) => (
        <Badge key={action} variant="outline">
          {pairingActionLabel(action)}
        </Badge>
      ))}
    </div>
  );
}
function typesSummary(context: UiComponentContext, flow: PairingFlow): string {
  const available = operationTypes(context);
  const types = flow.types.length ? flow.types : available;
  if (!types.length) return "—";
  const unique = new Set(types);
  const all =
    types.includes("*") ||
    (available.length > 0 && unique.size === available.length && available.every((kind) => unique.has(kind)));
  return all ? t("pairing-summary-all-types") : types.join(", ");
}
function summaryRows(context: UiComponentContext, channel: PairingChannel, flow: PairingFlow, workspaceName: string) {
  const origin = originOf();
  const actions = flow.actions.length ? flow.actions : ["read", "create", "update", "delete"];
  const codeClass = "font-mono text-code text-ink";
  const rows: readonly UiDefinitionListItem[] = [
    { id: "workspace", label: t("pairing-summary-workspace"), value: workspaceName || "—" },
    {
      id: "command",
      label: t("pairing-summary-command"),
      value: <code className={codeClass}>{commandFor(channel, origin)}</code>,
    },
    { id: "source", label: t("pairing-summary-source"), value: <code className={codeClass}>{origin || "—"}</code> },
    { id: "actions", label: t("pairing-summary-actions"), value: actionBadges(context, actions) },
    { id: "types", label: t("pairing-summary-types"), value: typesSummary(context, flow) },
    { id: "expires", label: t("pairing-summary-expires"), value: t("pairing-validity") },
  ];
  return rows;
}
function ConsentSummary(props: ConsentSummaryProps): ReactElement {
  const List = props.context.component<UiDefinitionListProps>("ui.definition-list");
  const rows = summaryRows(props.context, props.channel, props.flow, props.workspaceName);
  return (
    <List
      variant="rows"
      items={rows}
      className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] px-4"
      data-testid="pairing-summary"
    />
  );
}

type ConsentFormBodyProps = {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly workspaceName: string;
  readonly remaining: string;
  readonly onName: (value: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onClose: () => void;
};
function ConsentFormBody({
  context,
  channel,
  flow,
  workspaceName,
  remaining,
  onName,
  onApprove,
  onReject,
  onClose,
}: ConsentFormBodyProps): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="flex min-w-0 flex-col gap-4" data-flow="device" data-surface="modal">
      <ConsentBadges context={context} channel={channel} code={flow.code} remaining={remaining} onClose={onClose} />
      <PageHeader
        title={t("pairing-request-title")}
        description={t("pairing-request-desc", { workspace: workspaceName || "—" })}
        className="mb-0"
      />
      <Form
        embedded
        stacked
        onSubmit={(event) => {
          event.preventDefault();
          if (!flow.busy) onApprove();
        }}
      >
        <ConsentNameField context={context} flow={flow} onName={onName} />
        <ConsentSummary context={context} channel={channel} flow={flow} workspaceName={workspaceName} />
        <ConsentButtons context={context} flow={flow} onReject={onReject} />
      </Form>
    </div>
  );
}

function ConsentFallback({
  context,
  body,
}: {
  readonly context: UiComponentContext;
  readonly body: ReactElement;
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card title={t("pairing-request-title")} content={<div className="flex min-w-0 flex-col gap-3">{body}</div>} />
  );
}

function ConsentDialog({
  context,
  open,
  onClose,
  children,
}: {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactElement;
}): ReactElement {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("pairing-request-title")}
      closeLabel={t("pairing-close")}
      hideHeader
      overlayClassName="!bg-black/60 backdrop-blur-md"
      className="!max-h-[calc(100dvh-2rem)] max-[560px]:w-[calc(100vw-1rem)] max-[560px]:!max-h-[calc(100dvh-1rem)]"
    >
      {children}
    </Dialog>
  );
}

type PairingConsentModalProps = {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly onName: (value: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onClose: () => void;
};
export function PairingConsentModal({
  context,
  open,
  channel,
  flow,
  onName,
  onApprove,
  onReject,
  onClose,
}: PairingConsentModalProps): ReactElement | null {
  const workspaceName = useWorkspaceName(context, open);
  const remaining = useRemaining(flow.expiresAt);
  const body = (
    <ConsentFormBody
      context={context}
      channel={channel}
      flow={flow}
      workspaceName={workspaceName}
      remaining={remaining}
      onName={onName}
      onApprove={onApprove}
      onReject={onReject}
      onClose={onClose}
    />
  );
  if (!context.hasReactComponent?.("ui.dialog")) return open ? <ConsentFallback context={context} body={body} /> : null;
  return (
    <ConsentDialog context={context} open={open} onClose={onClose}>
      {body}
    </ConsentDialog>
  );
}

export function PairingApproved({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  const Card = context.component("ui.card");
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  return (
    <Card
      variant="soft"
      content={
        <Message
          kind="message"
          testId="pairing-approved"
          className="flex min-w-0 items-center gap-2 text-small text-ink"
        >
          <Icon name="check" size={16} className="shrink-0" />
          <span>{t("pairing-saved")}</span>
        </Message>
      }
    />
  );
}

const clientRow = (client: PairingClient) => ({
  id: client.id,
  client: client.name,
  type: pairingClientNew(client) ? `${pairingClientType(client)} · ${t("pairing-new")}` : pairingClientType(client),
  access: client.actions.map(pairingActionLabel).join(", ") || "—",
  lastUsedAt: formatLastUsed(client.lastUsedAt),
});
const clientControls = (client: PairingClient, onRevoke: (client: PairingClient) => void) => ({
  actions: [
    {
      id: "revoke",
      label: t("pairing-revoke"),
      variant: "outline" as const,
      onClick: () => {
        onRevoke(client);
      },
    },
  ],
});
function PairingClientsTable({
  context,
  clients,
  onRevoke,
}: {
  readonly context: UiComponentContext;
  readonly clients: readonly PairingClient[];
  readonly onRevoke: (client: PairingClient) => void;
}): ReactElement {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const fields = [
    { key: "client", label: t("pairing-col-client") },
    { key: "type", label: t("pairing-col-type") },
    { key: "access", label: t("pairing-col-access") },
    { key: "lastUsedAt", label: t("pairing-col-last-used") },
  ];
  return (
    <Collection
      {...staticCollection({ entityKind: "page", id: "settings-pairing" }, clients.map(clientRow), fields, "client")}
      badgeColumns={["type"]}
      mobileColumns={["type", "access", "lastUsedAt"]}
      rowControls={(row) => {
        const client = clients.find((entry) => entry.id === row.id);
        return client ? clientControls(client, onRevoke) : undefined;
      }}
      hideChrome
    />
  );
}

export function PairingClients({
  context,
  clients,
  onRevoke,
}: {
  readonly context: UiComponentContext;
  readonly clients: readonly PairingClient[];
  readonly onRevoke: (client: PairingClient) => void;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="pairing-clients">
      <Header variant="section" title={t("pairing-clients")} />
      {clients.length ? (
        <PairingClientsTable context={context} clients={clients} onRevoke={onRevoke} />
      ) : (
        <p className="m-0 text-small text-muted">{t("pairing-clients-empty")}</p>
      )}
    </div>
  );
}

export function PairingSectionHeader({
  context,
  state,
  channel,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly state: PairingState;
  readonly channel: PairingChannel;
  readonly headingId: string;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="min-w-0" data-state={state} data-channel={channel}>
      <PageHeader id={headingId} title={t("pairing-title")} description={t("pairing-desc")} />
    </div>
  );
}
