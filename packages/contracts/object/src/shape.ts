export type Check<T> = (raw: unknown) => raw is T;
export const schema = <T>(check: Check<T>) => ({
  parse(raw: unknown): T {
    if (!check(raw)) throw new TypeError("Invalid object contract data");
    return raw;
  },
});
export const key = (raw: unknown): raw is string =>
  typeof raw === "string" && raw.trim() !== "" && !["__proto__", "constructor", "prototype"].includes(raw);
export const record = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" &&
  raw !== null &&
  [null, Object.prototype].includes(Object.getPrototypeOf(raw) as object | null) &&
  Reflect.ownKeys(raw).every((k) => key(k) && Object.hasOwn(Object.getOwnPropertyDescriptor(raw, k) ?? {}, "value"));
export const shape = (
  raw: unknown,
  fields: Record<string, (value: unknown) => boolean>,
  optional: string[] = [],
): boolean =>
  record(raw) &&
  Reflect.ownKeys(raw).every((k) => Object.hasOwn(fields, k)) &&
  Object.entries(fields).every(([k, check]) => (Object.hasOwn(raw, k) ? check(raw[k]) : optional.includes(k)));
export const oneOf =
  <T extends string>(...values: T[]) =>
  (raw: unknown): raw is T =>
    values.some((v) => raw === v);
export const array =
  <T>(check: Check<T>) =>
  (raw: unknown): raw is T[] => {
    if (!Array.isArray(raw) || Reflect.ownKeys(raw).length !== raw.length + 1) return false;
    for (let i = 0; i < raw.length; i++) {
      const d = Object.getOwnPropertyDescriptor(raw, i);
      if (!d || !Object.hasOwn(d, "value") || !check(d.value)) return false;
    }
    return true;
  };
export const unique = (values: readonly string[]) => new Set(values).size === values.length;
export const int = (raw: unknown): raw is number => typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0;
