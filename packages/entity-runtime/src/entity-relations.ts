/** A relation owned by the source entity of the declaration. */
export interface ExactRelation {
  readonly relation: string;
  readonly to: string;
  /** Forward and inverse labels, respectively. */
  readonly labels: Readonly<Record<"en" | "ru", readonly [string, string]>>;
}

export interface RelationDeclaration {
  readonly kind: string;
  readonly exact?: readonly ExactRelation[];
  readonly parents: readonly {
    readonly relation?: string | undefined;
    readonly targets: readonly string[];
    readonly fillOnly?: boolean;
    readonly side?: "from" | "to";
  }[];
  readonly endpoints?: Readonly<Record<string, { readonly from: readonly string[]; readonly to: readonly string[] }>>;
}

type RelationClass = "owner/manual" | "fill-only" | "one-of" | "trace";

interface DirectedRelation {
  readonly from: string;
  readonly to: string;
  readonly relation?: string | undefined;
  readonly class: RelationClass;
  readonly labels?: ExactRelation["labels"];
  readonly id?: string;
}

function* declaredRelations(item: RelationDeclaration): Iterable<DirectedRelation> {
  for (const parent of item.parents) {
    const kind = parent.fillOnly ? "fill-only" : parent.targets.length > 1 ? "one-of" : "owner/manual";
    for (const to of parent.targets) {
      const endpoints = parent.side === "to" ? { from: to, to: item.kind } : { from: item.kind, to };
      yield { ...endpoints, relation: parent.relation, class: kind };
    }
  }
  for (const { relation, to, labels } of item.exact ?? []) {
    yield { id: JSON.stringify([item.kind, relation, to]), from: item.kind, to, relation, labels, class: "trace" };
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

function mergeRelation(prior: DirectedRelation | undefined, edge: DirectedRelation): DirectedRelation {
  if (!prior) return edge;
  if (edge.class !== "trace") return { ...prior, ...edge };
  return edge.labels ? { ...prior, ...edge, class: prior.class } : prior;
}

export function normalizeEntityRelations(declarations: readonly RelationDeclaration[]) {
  const pairs = new Map<string, DirectedRelation>();
  for (const item of declarations) {
    for (const edge of declaredRelations(item)) {
      const key = JSON.stringify([edge.from, edge.relation, edge.to]);
      pairs.set(key, mergeRelation(pairs.get(key), edge));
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
