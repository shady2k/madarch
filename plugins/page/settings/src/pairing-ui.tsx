import type { ReactElement } from "react";
import {
  staticCollection,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiIconProps,
  type UiInputProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { PairingFlow } from "./pairing-flow.ts";
import {
  formatLastUsed,
  pairingActionLabel,
  pairingClientNew,
  pairingClientType,
  type PairingChannel,
  type PairingClient,
  type PairingState,
} from "./pairing-model.ts";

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

export function PairingCommands({
  context,
  channel,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly origin: string;
}): ReactElement {
  const suffix = origin ? ` --api-url ${origin}` : "";
  const commands =
    channel === "cli" ? [`madarch connect${suffix}`] : [`madarch connect-mcp${suffix}`, `madarch mcp${suffix}`];
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="pairing-command-row" data-channel={channel}>
      <code className="min-w-0 break-all font-mono text-small text-ink" data-testid="pairing-origin">
        {origin || "—"}
      </code>
      {commands.map((command, index) => (
        <CopyCommand
          key={command}
          context={context}
          command={command}
          testId={`pairing-command-${channel}-${String(index)}`}
        />
      ))}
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
    <Field label={t("pairing-code")} hint={t("pairing-code-hint")} {...(error ? { error } : {})} required>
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
  className,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly className?: string;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions {...(className ? { className } : {})}>
      <Button type="submit" size="sm" fit className="!h-[var(--control-page)] whitespace-nowrap">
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
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <Form
      className="!my-0"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Layout className="!grid-cols-1 !items-start !gap-3 min-[561px]:!grid-cols-[minmax(0,1fr)_auto]">
        <PairingCodeField context={context} code={code} error={error} onCode={onCode} />
        <PairingSubmit context={context} label={t("pairing-continue")} className="min-[561px]:pt-6" />
      </Layout>
    </Form>
  );
}

function ConsentCodeSummary({
  channel,
  code,
}: {
  readonly channel: PairingChannel;
  readonly code: string;
}): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-2 text-small text-secondary">
      <span>{t("pairing-code")}:</span>
      <code className="font-mono text-ink" data-testid="pairing-confirm-code">
        {code}
      </code>
      <span>·</span>
      <span>{channel === "cli" ? "CLI" : "MCP"}</span>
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
    <Field label={t("pairing-name")} {...(flow.nameError ? { error: flow.nameError } : {})} required>
      <Input
        value={flow.name}
        placeholder={t("pairing-name-placeholder")}
        autoComplete="off"
        disabled={flow.busy}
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
    <Actions>
      <Button type="submit" disabled={flow.busy} size="sm">
        {flow.busy ? t("pairing-busy") : t("pairing-approve")}
      </Button>
      <Button type="button" variant="outline" disabled={flow.busy} size="sm" onClick={onReject}>
        {t("pairing-reject")}
      </Button>
    </Actions>
  );
}

function ConsentFormBody({
  context,
  channel,
  flow,
  onName,
  onApprove,
  onReject,
}: {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly onName: (value: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
}): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <div className="flex min-w-0 flex-col gap-3" data-flow="device" data-surface="modal">
      <ConsentCodeSummary channel={channel} code={flow.code} />
      <Form
        onSubmit={(event) => {
          event.preventDefault();
          if (!flow.busy) onApprove();
        }}
      >
        <Layout>
          <ConsentNameField context={context} flow={flow} onName={onName} />
          <ConsentButtons context={context} flow={flow} onReject={onReject} />
        </Layout>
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
    <Card
      title={t("pairing-confirm-title")}
      content={
        <div className="flex min-w-0 flex-col gap-3">
          <p className="m-0 text-small text-secondary">{t("pairing-confirm-lead")}</p>
          {body}
        </div>
      }
    />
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
      title={t("pairing-confirm-title")}
      subtitle={t("pairing-confirm-lead")}
      closeLabel={t("pairing-close")}
    >
      {children}
    </Dialog>
  );
}

export function PairingConsentModal({
  context,
  open,
  channel,
  flow,
  onName,
  onApprove,
  onReject,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly onName: (value: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const body = (
    <ConsentFormBody
      context={context}
      channel={channel}
      flow={flow}
      onName={onName}
      onApprove={onApprove}
      onReject={onReject}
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
  return (
    <Card
      variant="soft"
      content={
        <div
          className="flex min-w-0 items-center gap-2 text-small text-ink"
          role="status"
          data-testid="pairing-approved"
        >
          <Icon name="check" size={16} className="shrink-0" />
          <span>{t("pairing-saved")}</span>
        </div>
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
