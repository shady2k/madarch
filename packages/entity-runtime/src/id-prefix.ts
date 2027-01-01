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

export function nextIdentifier(prefix: string, existing: Iterable<string | undefined>): string {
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

const identifierLocks = new WeakMap<object, Map<string, Promise<void>>>();

function identifierLockKey(context: Pick<OperationContext, "workspaceId">, entityType: string): string {
  return `${context.workspaceId}\0${entityType}`;
}

export async function withIdentifierLock<T>(
  owner: object,
  context: Pick<OperationContext, "workspaceId">,
  entityType: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = identifierLockKey(context, entityType);
  let bucket = identifierLocks.get(owner);
  if (!bucket) {
    bucket = new Map();
    identifierLocks.set(owner, bucket);
  }
  const previous = bucket.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(
    () => current,
    () => current,
  );
  bucket.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (bucket.get(key) === tail) bucket.delete(key);
  }
}
