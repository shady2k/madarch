import type { Delivery } from "@madarch/contract-queue";

export const deliveryKey = ({ event, channel, subscriptionId }: Delivery): string =>
  JSON.stringify([event.workspaceId, event.id, subscriptionId, channel]);

export function validateDelivery(delivery: Delivery): void {
  const { channel, subscriptionId, event, notBefore, retryLimit } = delivery;
  if (![channel, subscriptionId, event.workspaceId, event.id, event.topic].every(Boolean))
    throw new Error("Incomplete delivery identity");
  if (notBefore !== undefined && !Number.isFinite(Date.parse(notBefore))) throw new Error("Invalid delivery time");
  if (retryLimit !== undefined) validateRetryLimit(retryLimit);
}

function validateRetryLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 2_147_483_647)
    throw new Error("Invalid delivery retry limit");
}
