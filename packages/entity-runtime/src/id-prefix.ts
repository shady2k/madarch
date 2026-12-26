import type { OperationContext } from "@madarch/contract-operations";

export type IdPrefixOverrides = (
  context: Pick<OperationContext, "workspaceId">,
) => Readonly<Record<string, string>> | undefined;

const PREFIX_RE = /^[A-Z][A-Z0-9]*$/;

export function assertIdPrefix(value: string): string {
  if (!PREFIX_RE.test(value)) throw new Error(`Invalid idPrefix: ${value}`);
  return value;
}

export function effectiveIdPrefix(
  base: string | undefined,
  entityType: string,
  context: Pick<OperationContext, "workspaceId">,
  overrides?: IdPrefixOverrides,
): string | undefined {
  if (base === undefined) return undefined;
  const validated = assertIdPrefix(base);
  const override = overrides?.(context)?.[entityType];
  if (override === undefined || override === "") return validated;
  return assertIdPrefix(override);
}

export function nextIdentifier(prefix: string, existing: Iterable<unknown>): string {
  assertIdPrefix(prefix);
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const value of existing) {
    if (typeof value !== "string") continue;
    const match = pattern.exec(value);
    if (!match?.[1]) continue;
    const number = Number(match[1]);
    if (Number.isSafeInteger(number) && number > max) max = number;
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}
