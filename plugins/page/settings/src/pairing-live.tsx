import { useEffect, useEffectEvent, useState } from "react";
import { pairingRequested, pairingResolved } from "@madarch/contract-auth";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { usePairingFlow } from "./pairing-flow.ts";
import { PairingConsentModal } from "./pairing-ui.tsx";
import type { PairingChannel } from "./pairing-model.ts";

export default function LivePairing({ context }: UiReactComponentProps) {
  const { subscribeEvent, signal } = context;
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const flow = usePairingFlow(context, () => {});
  const requested = useEffectEvent((payload: unknown) => {
    const input = record(payload);
    if (signal.aborted || typeof input?.code !== "string" || typeof input.expiresAt !== "string") return;
    if (!(Date.parse(input.expiresAt) > Date.now()) || (input.adapter !== "cli" && input.adapter !== "mcp")) return;
    setChannel(input.adapter);
    flow.openCode(input.code);
  });
  const resolved = useEffectEvent((payload: unknown) => {
    const input = record(payload);
    if (!signal.aborted && input?.code === flow.code) flow.resolve(input.decision === "approved");
  });
  useEffect(() => {
    const offRequest = subscribeEvent?.(pairingRequested.id, pairingRequested.eventVersion, requested);
    const offResolve = subscribeEvent?.(pairingResolved.id, pairingResolved.eventVersion, resolved);
    return () => {
      offRequest?.();
      offResolve?.();
    };
  }, [subscribeEvent]);
  if (flow.phase !== "confirm") return null;
  return (
    <PairingConsentModal
      context={context}
      open
      channel={channel}
      flow={flow}
      onName={flow.setName}
      onApprove={flow.approve}
      onReject={flow.reject}
      onClose={flow.close}
    />
  );
}
