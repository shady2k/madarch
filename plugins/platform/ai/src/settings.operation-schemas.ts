export const input = { type: "object", additionalProperties: false } as const;
const profileProperties = { profileId: { type: "string", minLength: 1 } } as const;
export const profileInput = { ...input, properties: profileProperties, required: ["profileId"] };
export const policyInput = {
  ...profileInput,
  required: [...profileInput.required, "enabled", "timeoutMs", "maxTurns"],
  properties: {
    ...profileProperties,
    presetId: { type: ["string", "null"] },
    model: { type: "string" },
    thoughtLevel: { type: "string" },
    enabled: { type: "boolean" },
    timeoutMs: { type: "integer", minimum: 1, maximum: 2147483647 },
    maxTurns: { type: ["integer", "null"], minimum: 1, maximum: 2147483647 },
  },
} as const;
const presetFields = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  profileId: { type: "string", minLength: 1 },
  model: { type: "string" },
  thoughtLevel: { type: "string" },
  timeoutMs: { type: "integer", minimum: 1, maximum: 2147483647 },
  maxTurns: { type: ["integer", "null"], minimum: 1, maximum: 2147483647 },
} as const;
export const presetCreateInput = {
  ...input,
  required: ["name", "profileId", "timeoutMs", "maxTurns"],
  properties: presetFields,
} as const;
export const presetUpdateInput = {
  ...input,
  required: ["id", "name", "profileId", "timeoutMs", "maxTurns"],
  properties: { id: { type: "string", minLength: 1 }, ...presetFields },
} as const;
export const presetDeleteInput = {
  ...input,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
} as const;
export const operationSchemas = [
  input,
  profileInput,
  policyInput,
  presetCreateInput,
  presetUpdateInput,
  presetDeleteInput,
] as const;
