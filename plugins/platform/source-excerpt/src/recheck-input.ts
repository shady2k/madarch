const KEYS = new Set(["sourceId", "requestId", "commitSha", "reason"]);

function record(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid input");
  return input as Record<string, unknown>;
}
function optional(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid input");
  return value.trim();
}
export type RecheckInput = {
  sourceId: string;
  requestId: string;
  commitSha?: string;
  reason?: string;
};
export function recheckInput(input: unknown): RecheckInput {
  const raw = record(input);
  const unknown = Object.keys(raw).find((key) => !KEYS.has(key));
  if (unknown) throw new Error(`Unknown field: ${unknown}`);
  const sourceId = raw["sourceId"];
  const requestId = raw["requestId"];
  if (typeof sourceId !== "string" || !sourceId.trim()) throw new Error("Invalid sourceId");
  if (typeof requestId !== "string" || !requestId.trim()) throw new Error("Invalid requestId");
  const commitSha = optional(raw["commitSha"]);
  if (commitSha !== undefined && !/^[0-9a-f]{7,40}$/i.test(commitSha)) throw new Error("Invalid commitSha");
  const reason = optional(raw["reason"]);
  return {
    sourceId: sourceId.trim(),
    requestId: requestId.trim(),
    ...(commitSha === undefined ? {} : { commitSha: commitSha.toLowerCase() }),
    ...(reason === undefined ? {} : { reason }),
  };
}
