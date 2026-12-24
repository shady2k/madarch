export const runEventPayload = {
  type: "object",
  properties: {
    runId: { type: "string", minLength: 1 },
    status: {
      type: "string",
      enum: ["running", "completed", "partial", "failed", "cancelled", "skipped", "denied", "revoked", "unknown"],
    },
  },
  required: ["runId", "status"],
  additionalProperties: false,
} as const;

export const operationSchemas = [runEventPayload];
