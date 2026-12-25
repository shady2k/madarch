import type { PlatformEvents } from "@madarch/contract-queue";
import { graphCommitPayload } from "./live-events.operation-schemas.ts";

export const graphCommitted = {
  slot: "event",
  id: "graph.committed",
  eventVersion: "1.0.0",
  payloadSchema: graphCommitPayload,
  locales: { en: { title: "Graph transaction committed" }, ru: { title: "Транзакция графа подтверждена" } },
} as const;

export function stageGraphCommit(events: PlatformEvents, handle: symbol, workspaceId: string, requestId: string) {
  return events.stage(handle, {
    id: `${graphCommitted.id}:${requestId}`,
    topic: graphCommitted.id,
    version: graphCommitted.eventVersion,
    workspaceId,
    payload: {},
  });
}
