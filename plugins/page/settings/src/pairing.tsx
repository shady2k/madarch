import { useState, type ReactElement, type ReactNode } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { usePairingClients } from "./pairing-clients.ts";
import { usePairingFlow, type PairingFlow } from "./pairing-flow.ts";
import { originOf, revokePairing, type PairingChannel, type PairingClient } from "./pairing-model.ts";
import {
  PairingApproved,
  PairingChannelSwitch,
  PairingClients,
  PairingCodeForm,
  PairingCommands,
  PairingConsentModal,
  PairingSectionHeader,
} from "./pairing-ui.tsx";

interface PairingView {
  readonly context: UiComponentContext;
  readonly channel: PairingChannel;
  readonly flow: PairingFlow;
  readonly clients: readonly PairingClient[];
  readonly onChannel: (channel: PairingChannel) => void;
  readonly onRevoke: (client: PairingClient) => void;
  readonly headingId: string;
}

const STEP_CLS =
  "grid min-w-0 grid-cols-[24px_minmax(0,1fr)] items-start gap-x-3 border-b border-line pb-5 pt-5 first:pt-0 last:border-b-0 last:pb-0 md:grid-cols-[32px_minmax(0,1fr)] md:gap-x-5";
const STEP_NUM_CLS = "pt-0.5 font-mono text-meta leading-5 tabular-nums text-muted";
const SETUP_ROW_CLS =
  "grid min-w-0 grid-cols-1 gap-x-4 gap-y-1.5 min-[561px]:grid-cols-[minmax(128px,26%)_minmax(0,1fr)]";
const SETUP_FIRST_ROW_CLS = `${SETUP_ROW_CLS} border-b border-[var(--border-subtle)] pb-3 min-[561px]:items-center`;
const SETUP_ADDRESS_ROW_CLS = `${SETUP_ROW_CLS} pt-3 min-[561px]:items-start`;
const SETUP_LABEL_CLS = "text-small text-secondary";

function PairingStep({
  number,
  contentClassName,
  children,
}: {
  readonly number: "01" | "02" | "03";
  readonly contentClassName: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className={STEP_CLS} data-pairing-step={number}>
      <div className={STEP_NUM_CLS} aria-hidden="true">
        {number}
      </div>
      <div className={contentClassName}>{children}</div>
    </div>
  );
}

function PairingBody({ context, channel, flow, clients, onChannel, onRevoke }: PairingView): ReactElement {
  return (
    <div className="mt-4 flex min-w-0 flex-col" data-testid="pairing-steps">
      <PairingStep number="01" contentClassName="flex min-w-0 flex-col">
        <div className={SETUP_FIRST_ROW_CLS}>
          <span className={SETUP_LABEL_CLS}>{t("pairing-channel")}</span>
          <div className="min-w-0">
            <PairingChannelSwitch context={context} channel={channel} onChange={onChannel} />
          </div>
        </div>
        <div className={SETUP_ADDRESS_ROW_CLS}>
          <span className={SETUP_LABEL_CLS}>{t("pairing-workspace-address")}</span>
          <div className="min-w-0">
            <PairingCommands context={context} channel={channel} origin={originOf()} />
          </div>
        </div>
      </PairingStep>
      <PairingStep number="02" contentClassName="flex min-w-0 flex-col gap-3">
        {flow.phase === "approved" ? <PairingApproved context={context} /> : null}
        <PairingCodeForm
          context={context}
          code={flow.code}
          error={flow.codeError}
          onCode={flow.setCode}
          onSubmit={flow.open}
        />
      </PairingStep>
      <PairingStep number="03" contentClassName="min-w-0">
        <PairingClients context={context} clients={clients} onRevoke={onRevoke} />
      </PairingStep>
    </div>
  );
}

function PairingScreen({ view }: { readonly view: PairingView }): ReactElement {
  const { context, channel, flow, headingId } = view;
  const open = flow.phase === "confirm";
  return (
    <section className="min-w-0 max-w-[980px]" data-state={flow.phase} data-channel={channel}>
      <PairingSectionHeader context={context} state={flow.phase} channel={channel} headingId={headingId} />
      <PairingBody {...view} />
      <PairingConsentModal
        context={context}
        open={open}
        channel={channel}
        flow={flow}
        onName={flow.setName}
        onApprove={flow.approve}
        onReject={flow.reject}
        onClose={flow.close}
      />
    </section>
  );
}

export function PairingForm({
  context,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly headingId: string;
}): ReactElement {
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const pairing = usePairingClients(context);
  const flow = usePairingFlow(context, pairing.reload);
  const revoke = (client: PairingClient) => {
    void revokePairing(context, client).then(
      () => {
        pairing.remove(client.id);
      },
      (error: unknown) => {
        pairing.notifyError(error);
      },
    );
  };
  const view: PairingView = {
    context,
    channel,
    flow,
    clients: pairing.clients,
    onChannel: setChannel,
    onRevoke: revoke,
    headingId,
  };
  return <PairingScreen view={view} />;
}
