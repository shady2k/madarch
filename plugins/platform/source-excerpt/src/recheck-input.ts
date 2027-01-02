import type { OperationSpec } from "@madarch/contract-operations";

const KEYS = new Set(["sourceId", "requestId", "commitSha", "reason"]);

export type RecheckInput = {
  sourceId: string;
  requestId: string;
  commitSha?: string;
  reason?: string;
};
export function recheckInput(input: Parameters<OperationSpec["handler"]>[0]): RecheckInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid input");
  const extra = Object.keys(input).find((key) => !KEYS.has(key));
  if (extra) throw new Error(`Unknown field: ${extra}`);
  return { ...recheckIds(input), ...recheckOptions(input) };
}
function recheckIds(input: object) {
  const sourceId = "sourceId" in input ? input.sourceId : undefined;
  const requestId = "requestId" in input ? input.requestId : undefined;
  if (typeof sourceId !== "string" || !sourceId.trim()) throw new Error("Invalid sourceId");
  if (typeof requestId !== "string" || !requestId.trim()) throw new Error("Invalid requestId");
  return { sourceId: sourceId.trim(), requestId: requestId.trim() };
}
function recheckOptions(input: object) {
  const commitSha = recheckCommit(input);
  const reason = "reason" in input ? input.reason : undefined;
  if (reason !== undefined && (typeof reason !== "string" || !reason.trim())) throw new Error("Invalid input");
  return {
    ...(commitSha === undefined ? {} : { commitSha }),
    ...(reason === undefined ? {} : { reason: reason.trim() }),
  };
}
function recheckCommit(input: object) {
  const value = "commitSha" in input ? input.commitSha : undefined;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid input");
  const sha = value.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error("Invalid commitSha");
  return sha.toLowerCase();
}
