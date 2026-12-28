export const input = { type: "object", additionalProperties: false } as const;
const profileProperties = { profileId: { type: "string", minLength: 1 } } as const;
export const profileInput = { ...input, properties: profileProperties, required: ["profileId"] };
export const policyInput = {
  ...profileInput,
  properties: { ...profileProperties, model: { type: "string" }, thoughtLevel: { type: "string" } },
} as const;
export const operationSchemas = [input, profileInput, policyInput] as const;
