import { z } from "zod";
export const key = z
  .string()
  .refine((value) => value.trim() !== "" && !["__proto__", "constructor", "prototype"].includes(value));
export const int = z.number().int().nonnegative();
export const unique = (values: readonly string[]) => new Set(values).size === values.length;

const childrenOf = (node: unknown, branch: string): unknown =>
  typeof node === "object" && node !== null ? Object.getOwnPropertyDescriptor(node, branch)?.value : undefined;
const counts = (groups: boolean, children: unknown) => groups || !Array.isArray(children);
const withinBudget = (length: number, limit: number, remaining: number) => length <= limit && length <= remaining;

// Walk only the recursive branch before Zod parses it, bounding cycles and work.
export function bounded(raw: unknown, branch: string, depth: number, limit: number, countGroups: boolean): boolean {
  const queue: Readonly<[unknown, number]>[] = [[raw, 1]];
  let count = 0;
  for (const [node, level] of queue) {
    if (level > depth) return false;
    const children = childrenOf(node, branch);
    if (counts(countGroups, children) && ++count > limit) return false;
    if (!Array.isArray(children)) continue;
    if (!withinBudget(children.length, limit, limit * depth - queue.length)) return false;
    for (const child of children as unknown[]) queue.push([child, level + 1]);
  }
  return true;
}
