export const input = { type: "object", additionalProperties: false } as const;
const profileProperties = { profileId: { type: "string", minLength: 1 } } as const;
export const profileInput = { ...input, properties: profileProperties, required: ["profileId"] };
export const policyInput = {
  ...profileInput,
  required: [...profileInput.required, "enabled", "timeoutMs", "maxTurns"],
  properties: {
    ...profileProperties,
    model: { type: "string" },
    thoughtLevel: { type: "string" },
    enabled: { type: "boolean" },
    timeoutMs: { type: "integer", minimum: 1, maximum: 2147483647 },
    maxTurns: { type: ["integer", "null"], minimum: 1, maximum: 2147483647 },
  },
} as const;
export const operationSchemas = [input, profileInput, policyInput] as const;
