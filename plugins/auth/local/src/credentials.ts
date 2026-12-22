import type { AuthAction, Delegation } from "@madarch/contract-auth";
export const text = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 256 && value.trim().length > 0 && !value.includes("\0");
export const types = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 256 &&
  value.every((v: unknown) => text(v) && !v.includes("*"));
const ACTIONS = new Set(["read", "create", "update", "delete"]);
export const actions = (value: unknown): value is readonly AuthAction[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 4 &&
  value.every((v: unknown) => typeof v === "string" && ACTIONS.has(v));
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
