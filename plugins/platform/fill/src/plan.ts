import type { Operations } from "@madarch/contract-operations";
export function discoverKinds(ops: Operations) {
  const [names, writable] = [new Set(ops.list()), new Map<string, string>()];
  const [linkable, readable] = [new Map<string, string>(), new Set<string>()];
  for (const name of names) {
    if (!name.endsWith(".upsert")) continue;
    const prefix = name.slice(0, -7);
    const kind = ops.describe(name)?.entityKind;
    if (!kind || !names.has(`${prefix}.schema`)) continue;
    writable.set(kind, prefix);
    if (names.has(`${prefix}.relation.link`)) linkable.set(kind, prefix);
    if (names.has(`${prefix}.resolve`)) readable.add(prefix);
  }
  return { writable, linkable, readable, names };
}
export type KindCatalog = ReturnType<typeof discoverKinds>;
