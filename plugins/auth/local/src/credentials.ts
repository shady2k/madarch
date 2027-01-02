import type { AuthAction, Delegation } from "@madarch/contract-auth";
export const text = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 256 && value.trim().length > 0 && !value.includes("\0");
const typeName = (value: unknown): value is string => text(value) && !value.includes("*");
export const types = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 256 && value.every(typeName);
const ACTIONS = new Set(["read", "create", "update", "delete"]);
const actionName = (value: unknown): value is AuthAction => typeof value === "string" && ACTIONS.has(value);
export const actions = (value: unknown): value is readonly AuthAction[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 4 && value.every(actionName);
export function expiry(date: unknown) {
  if (date === undefined) return null;
  if (!text(date) || !(Date.parse(date) > Date.now())) throw new Error("Invalid token expiry");
  return new Date(date).toISOString();
}
export function validateDelegation(input: Delegation): Delegation {
  const { principalId, workspaceId, name, actions: a, types: t, expiresAt } = input;
  if (![principalId, workspaceId, name].every(text) || !actions(a) || !types(t)) throw new Error("Invalid delegation");
  const date = expiry(expiresAt);
  return { principalId, workspaceId, name, actions: a, types: t, ...(date ? { expiresAt: date } : {}) };
}
