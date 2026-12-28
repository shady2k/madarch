export interface RelationDeclaration {
  readonly kind: string;
  readonly parents: readonly {
    readonly relation?: string | undefined;
    readonly targets: readonly string[];
    readonly fillOnly?: boolean;
  }[];
  readonly endpoints?: Readonly<Record<string, { readonly from: readonly string[]; readonly to: readonly string[] }>>;
}

type RelationClass = "owner/manual" | "fill-only" | "one-of" | "trace";

interface DirectedRelation {
  readonly from: string;
  readonly to: string;
  readonly relation?: string | undefined;
  readonly class: RelationClass;
}

function* declaredRelations(item: RelationDeclaration): Iterable<DirectedRelation> {
  for (const parent of item.parents) {
    const kind = parent.fillOnly ? "fill-only" : parent.targets.length > 1 ? "one-of" : "owner/manual";
    for (const to of parent.targets) {
      yield { from: item.kind, to, relation: parent.relation, class: kind };
    }
  }
  yield* traceRelations(item);
}

function* traceRelations(item: RelationDeclaration): Iterable<DirectedRelation> {
  for (const [relation, endpoints] of Object.entries(item.endpoints ?? {})) {
    for (const from of endpoints.from) {
      for (const to of endpoints.to) {
        yield { from, to, relation, class: "trace" };
      }
    }
  }
}

export function normalizeEntityRelations(declarations: readonly RelationDeclaration[]) {
  const pairs = new Map<string, DirectedRelation>();
  for (const item of declarations) {
    for (const edge of declaredRelations(item)) {
      const key = JSON.stringify([edge.from, edge.relation, edge.to]);
      if (edge.class !== "trace" || !pairs.has(key)) pairs.set(key, edge);
    }
  }
  const outgoing = new Map<string, DirectedRelation[]>();
  const inverse = new Map<string, DirectedRelation[]>();
  for (const edge of pairs.values()) {
    const from = outgoing.get(edge.from) ?? [];
    from.push(edge);
    outgoing.set(edge.from, from);
    const to = inverse.get(edge.to) ?? [];
    to.push(edge);
    inverse.set(edge.to, to);
  }
  return { outgoing, inverse };
}
