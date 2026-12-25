import { useState, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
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
}

function PairingBody({ context, channel, flow, clients, onChannel, onRevoke }: PairingView): ReactElement {
  return (
    <div className="mt-4 flex min-w-0 flex-col gap-4">
      <PairingChannelSwitch context={context} channel={channel} onChange={onChannel} />
      <PairingCommands context={context} channel={channel} origin={originOf()} />
      {flow.phase === "approved" ? <PairingApproved context={context} /> : null}
      <PairingCodeForm
        context={context}
        code={flow.code}
        error={flow.codeError}
        onCode={flow.setCode}
        onSubmit={flow.open}
      />
      <PairingClients context={context} clients={clients} onRevoke={onRevoke} />
    </div>
  );
}

function PairingScreen({ view }: { readonly view: PairingView }): ReactElement {
  const { context, channel, flow } = view;
  const open = flow.phase === "confirm" || flow.phase === "error";
  return (
    <section
      className="min-w-0 max-w-[980px]"
      data-settings-section="pairing"
      data-state={flow.phase}
      data-channel={channel}
    >
      <PairingSectionHeader context={context} state={flow.phase} channel={channel} />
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

export function PairingForm({ context }: { readonly context: UiComponentContext }): ReactElement {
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
  };
  return <PairingScreen view={view} />;
}
