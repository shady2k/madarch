import { useState, type ReactElement } from "react";
import type {
  UiComponentContext,
  UiDefinitionListItem,
  UiDefinitionListProps,
  UiStackProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { usePairingClients } from "./pairing-clients.ts";
import { usePairingFlow, type PairingFlow } from "./pairing-flow.ts";
import {
  originOf,
  pairingErrorMessage,
  revokePairing,
  type PairingChannel,
  type PairingClient,
} from "./pairing-model.ts";
import {
  PairingApproved,
  PairingChannelSwitch,
  PairingCliCommand,
  PairingClients,
  PairingCodeForm,
  PairingConsentModal,
  PairingMcpGroups,
  PairingOrigin,
  PairingSectionHeader,
  PairingStepCards,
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

function pairingChannelDetails(context: UiComponentContext, channel: PairingChannel, origin: string): ReactElement {
  return channel === "cli" ? (
    <div className="flex min-w-0 flex-col gap-3">
      <PairingCliCommand context={context} origin={origin} />
      <PairingStepCards context={context} />
    </div>
  ) : (
    <PairingMcpGroups context={context} origin={origin} />
  );
}

function pairingRows(
  context: UiComponentContext,
  channel: PairingChannel,
  origin: string,
  onChannel: (channel: PairingChannel) => void,
): readonly UiDefinitionListItem[] {
  return [
    {
      id: "address",
      label: t("pairing-workspace-address"),
      value: <PairingOrigin context={context} origin={origin} />,
    },
    {
      id: "channel",
      label: t("pairing-channel"),
      value: (
        <div className="flex min-w-0 flex-col gap-3">
          <PairingChannelSwitch context={context} channel={channel} onChange={onChannel} />
          {pairingChannelDetails(context, channel, origin)}
        </div>
      ),
      align: "start",
    },
  ];
}

function PairingBody({ context, channel, flow, clients, onChannel, onRevoke }: PairingView): ReactElement {
  const Stack = context.component<UiStackProps>("ui.stack");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const origin = originOf();
  return (
    <Stack gap={5} className="mt-4" data-testid="pairing-steps">
      <List variant="ruled" items={pairingRows(context, channel, origin, onChannel)} />
      <div className="flex min-w-0 flex-col gap-3">
        {flow.phase === "approved" ? <PairingApproved context={context} /> : null}
        <PairingCodeForm
          context={context}
          code={flow.code}
          error={flow.codeError}
          onCode={flow.setCode}
          onSubmit={flow.open}
        />
      </div>
      <div className="min-w-0">
        <PairingClients context={context} clients={clients} onRevoke={onRevoke} />
      </div>
    </Stack>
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
        pairing.notifyError(pairingErrorMessage(error));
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
