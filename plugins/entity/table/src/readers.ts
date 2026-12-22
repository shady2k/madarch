import type { Edge, Node, Snapshot } from "@madarch/entity-runtime";

interface Witness {
  readonly module: Node;
  readonly directory: Node;
  readonly file: Node;
  readonly symbol: Node;
  readonly edges: readonly Edge[];
}

function index(snapshot: Snapshot): ReadonlyMap<string, Edge[]> {
  const byEndpoint = new Map<string, Edge[]>();
  for (const edge of snapshot.edges.values()) {
    if (!edge.active) continue;
    const key = edge.relationType === "code.symbol-file" ? edge.fromId : edge.toId;
    const edges = byEndpoint.get(key) ?? [];
    edges.push(edge);
    byEndpoint.set(key, edges);
  }
  return byEndpoint;
}

function typed(snapshot: Snapshot, id: string, type: string): Node | undefined {
  const node = snapshot.nodes.get(id);
  return node?.entityType === type ? node : undefined;
}

function moduleWitnesses(
  snapshot: Snapshot,
  byEndpoint: ReadonlyMap<string, Edge[]>,
  edges: readonly [Edge, Edge, Edge],
): Witness[] {
  const [read, declares, contains] = edges;
  const symbol = typed(snapshot, read.fromId, "symbol");
  const file = typed(snapshot, declares.toId, "file");
  const directory = typed(snapshot, contains.fromId, "directory");
  if (!symbol || !file || !directory) return [];
  return (byEndpoint.get(directory.id) ?? []).flatMap((folder) => {
    if (folder.relationType !== "code.module-folder") return [];
    const module = typed(snapshot, folder.fromId, "module");
    return module ? [{ module, directory, file, symbol, edges: [folder, contains, declares, read] }] : [];
  });
}

function readWitnesses(snapshot: Snapshot, byEndpoint: ReadonlyMap<string, Edge[]>, read: Edge): Witness[] {
  return (byEndpoint.get(read.fromId) ?? [])
    .filter((edge) => edge.relationType === "code.symbol-file" && edge.fromId === read.fromId)
    .flatMap((declares) =>
      (byEndpoint.get(declares.toId) ?? [])
        .filter((edge) => edge.relationType === "code.contains" && edge.toId === declares.toId)
        .flatMap((contains) => moduleWitnesses(snapshot, byEndpoint, [read, declares, contains])),
    );
}

export function readers(snapshot: Snapshot, id: string) {
  const table = typed(snapshot, id, "table");
  if (!table) return null;
  const byEndpoint = index(snapshot);
  const witnesses = (byEndpoint.get(id) ?? [])
    .filter((edge) => edge.relationType === "code.reads-table" && edge.toId === id)
    .flatMap((edge) => readWitnesses(snapshot, byEndpoint, edge));
  const byModule = new Map<string, { module: Node; witnesses: Witness[] }>();
  for (const witness of witnesses) {
    const entry = byModule.get(witness.module.id) ?? { module: witness.module, witnesses: [] };
    entry.witnesses.push(witness);
    byModule.set(witness.module.id, entry);
  }
  return { table, items: [...byModule.values()].sort((a, b) => a.module.id.localeCompare(b.module.id)) };
}
