/**
 * The catalogue's own tree (ALX-3059, ALX-3088): the areas a reader picks from, the subgroups each area holds, and the
 * area every declared kind stands in. One map answers the list and the counters, so a kind is counted in the area it is
 * shown in — a group that names no parent, or a parent the product does not declare, is an area of its own, and a kind
 * whose group is null or undeclared stands in «Прочее» (ALX-3097).
 *
 * The tree is built once per index slice, never inside a render: the page reads the areas of five hundred kinds on every
 * keystroke of its search, and a map rebuilt per kind and per area made that search lag (ALX-3096).
 */

/** The area that holds the kinds no declared group names: an address value of its own, never «all areas». */
export const OTHER_AREA = '-';

/** One kind as the catalogue index answers it: every declared kind, whether the product takes it or not. */
export interface IndexKind {
  readonly key: string;
  readonly one: string;
  readonly many: string;
  readonly definition: string | null;
  readonly group: string | null;
  readonly count: number;
  /** The product takes the kind and its policy is not `none`: it is in the product even at zero records. */
  readonly inProduct: boolean;
  readonly templatePolicy: string;
  /** The kind's catalogue entry, when its page is reachable; a kind available to connect has none. */
  readonly entryId: string | null;
}

export interface IndexGroup {
  readonly name: string;
  readonly labels: Readonly<Record<string, string | undefined>>;
  readonly parent: string | null;
}

/** The catalogue's own answer: the declared kinds and the product's groups, read in the page's request (ALX-3059). */
export interface CatalogueIndex {
  readonly kinds: readonly IndexKind[];
  readonly groups: readonly IndexGroup[];
}

export interface Subgroup {
  readonly id: string;
  readonly label: string;
  readonly kinds: readonly IndexKind[];
}

export interface Area {
  readonly id: string;
  readonly label: string;
  readonly direct: readonly IndexKind[];
  readonly subgroups: readonly Subgroup[];
}

/** The catalogue's areas and the area of every kind, both read from one walk of the group tree. */
export interface CatalogueAreas {
  readonly areas: readonly Area[];
  readonly areaOfKind: ReadonlyMap<string, string>;
}

/** The catalogue's top areas, their direct kinds and their sub-areas, in the manifest's group order. */
export function catalogueAreas(index: CatalogueIndex | null, language: string): CatalogueAreas {
  const groups = index?.groups ?? [];
  const kinds = index?.kinds ?? [];
  const declared = new Map(groups.map((group) => [group.name, group]));
  const labelOf = (group: IndexGroup): string => group.labels[language] ?? group.labels.en ?? group.name;
  // A group that names no parent, or a parent the product does not declare, is an area of its own.
  const roots: IndexGroup[] = groups.filter((group) => group.parent === null || !declared.has(group.parent));
  const rootOfGroup = new Map<string, string>(roots.map((root) => [root.name, root.name]));
  for (const group of groups) {
    if (rootOfGroup.has(group.name)) continue;
    let held = group;
    const seen = new Set<string>([group.name]);
    while (held.parent !== null && declared.has(held.parent) && !seen.has(held.parent)) {
      const parent = held.parent;
      seen.add(parent);
      const top = rootOfGroup.get(parent);
      if (top !== undefined) { rootOfGroup.set(group.name, top); break; }
      held = declared.get(parent)!;
    }
    // A chain that never reaches a declared root (a cycle) leaves its group an area of its own, counted like any other.
    if (!rootOfGroup.has(group.name)) {
      rootOfGroup.set(group.name, group.name);
      roots.push(group);
    }
  }
  const areaOfKind = new Map<string, string>();
  const heldByArea = new Map<string, IndexKind[]>();
  const heldByGroup = new Map<string, IndexKind[]>();
  for (const kind of kinds) {
    const area = kind.group === null || !declared.has(kind.group) ? OTHER_AREA : rootOfGroup.get(kind.group) ?? OTHER_AREA;
    areaOfKind.set(kind.key, area);
    const held = heldByArea.get(area);
    if (held === undefined) heldByArea.set(area, [kind]); else held.push(kind);
    if (kind.group !== null) {
      const nested = heldByGroup.get(kind.group);
      if (nested === undefined) heldByGroup.set(kind.group, [kind]); else nested.push(kind);
    }
  }
  const areas: Area[] = roots.map((root) => {
    const children = groups.filter((group) => group.parent === root.name);
    const nested = new Set(children.map((child) => child.name));
    return {
      id: root.name,
      label: labelOf(root),
      // A kind of the area that no subgroup of it holds stands under the area itself — its own kinds, and any deeper
      // group the manifest nests: every kind of the area is drawn somewhere, so the counters and the rows agree.
      direct: (heldByArea.get(root.name) ?? []).filter((kind) => kind.group === null || !nested.has(kind.group)),
      subgroups: children.map((child) => ({ id: child.name, label: labelOf(child), kinds: heldByGroup.get(child.name) ?? [] })),
    };
  });
  const loose = heldByArea.get(OTHER_AREA) ?? [];
  if (loose.length > 0) areas.push({ id: OTHER_AREA, label: '', direct: loose, subgroups: [] });
  return { areas, areaOfKind };
}
