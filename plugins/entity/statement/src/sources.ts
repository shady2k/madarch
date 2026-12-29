import type { Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
import { enrichEdgeLabel, readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";
export type Data = Readonly<Record<string, unknown>>;
export const object = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
export const record = (v: unknown): Data => {
  if (!object(v)) throw new Error("Expected object");
  return v;
};
export const string = (v: unknown): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error("Expected non-empty string");
  return v;
};
export type Access = { graph: Graph; scope: Scope; signal: AbortSignal; context: OperationContext; now: () => string };
export const snapshot = (a: Access, q: Query) => readSnapshot(a.graph, a.scope, a.signal, 200, { limit: 200, ...q });
export const restricted = Object.freeze({ redacted: true, status: "restricted" });
const getNames = (nodes: readonly Node[]) => [...new Set(nodes.map((n) => `${n.entityType}.get`))];
export const visibleTypes = (a: Access, nodes: readonly Node[]) =>
  new Set((a.context.describeWorkspaceReads?.(getNames(nodes)) ?? []).map((d) => d.name));
export const canRead = (allowed: ReadonlySet<string>, n?: Node) => Boolean(n && allowed.has(`${n.entityType}.get`));
export const sourceNodes = async (a: Access, ids: readonly string[]) => {
  const nodes = new Map<string, Node>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const batch = await snapshot(a, { ids: unique.slice(i, i + 200).map((id) => `node:${id}`) });
    for (const [id, n] of batch.nodes) nodes.set(id, n);
  }
  return nodes;
};
const other = (e: Edge, id: string) => (e.fromId === id ? e.toId : e.fromId);
const active = (edges: Iterable<Edge>) => [...edges].filter((e) => e.active);
export const grounds = (edges: Iterable<Edge>) => active(edges).filter((e) => e.relationType === "grounded-in");
export const edgesAt = async (a: Access, id: string) =>
  active((await snapshot(a, { edgeEndpointId: id })).edges.values());
// Keep raw provenance on authorized edges, not on the public node.
const keys = "id entityType title version createdAt updatedAt updatedBy ownerApproved ownerApprovalBinding".split(" ");
keys.push(...Object.keys(schema.fields));
export const publicNode = (n: Data) =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(n, k)).map((k) => [k, n[k]]));
const asData = (v: unknown): Data => (object(v) ? v : {});
const nonBlank = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isHex64 = (v: unknown): v is string => typeof v === "string" && /^[a-f\d]{64}$/i.test(v);
const normText = (raw: string) =>
  raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim();
async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
const decisionText = (v: Data): string =>
  nonBlank(v["text"])
    ? v["text"]
    : nonBlank(v["decision"])
      ? v["decision"]
      : typeof v["title"] === "string"
        ? v["title"]
        : "";
const externalTypes = new Set(["document", "research", "note", "external-system"]);
function lineSlice(text: string, start: number, end: number): string | undefined {
  const lines = text.split(/\r?\n/);
  if (start < 0 || end < start || end >= lines.length) return undefined;
  return lines.slice(start, end + 1).join("\n");
}
const isFileLikeSource = (source: Node): boolean =>
  source["fillMode"] === "deterministic" || source["entityType"] === "document" || source["entityType"] === "note";

const locKeys = ["source", "path", "commitSha"];
const hasSameFileLocator = (edgeEv: Data, srcEv: Data): boolean =>
  locKeys.every((k) => nonBlank(edgeEv[k]) && edgeEv[k] === srcEv[k]) &&
  Number.isSafeInteger(edgeEv["lineStart"]) &&
  Number.isSafeInteger(edgeEv["lineEnd"]);

async function matchesFileSlice(
  source: Node,
  edgeEv: Data,
  offset: number,
  target?: string,
): Promise<string | undefined> {
  const [s, e] = [Number(edgeEv["lineStart"]) - offset, Number(edgeEv["lineEnd"]) - offset];
  for (const field of ["content", "code", "body", "text"]) {
    const raw = source[field];
    const slice = typeof raw === "string" ? lineSlice(raw, s, e) : undefined;
    if (!slice?.trim()) continue;
    const rawHex = await sha256(slice);
    const normHex = await sha256(normText(slice));
    if (!target || rawHex === target || normHex === target) return rawHex;
  }
  return undefined;
}

async function computeFileBinding(source: Node, edgeEv: Data): Promise<Data | undefined> {
  const srcEv = asData(source["evidence"]);
  if (!isFileLikeSource(source) || !hasSameFileLocator(edgeEv, srcEv) || !isHex64(edgeEv["digest"])) return undefined;
  const offset = source["sourceLineStart"] ?? srcEv["lineStart"];
  if (!Number.isSafeInteger(offset)) return undefined;
  const rawHex = await matchesFileSlice(source, edgeEv, Number(offset), edgeEv["digest"].toLowerCase());
  if (!rawHex) return undefined;
  const sourceLocator = `file:${String(edgeEv["source"])}|${String(edgeEv["path"])}|${String(edgeEv["commitSha"])}|${String(edgeEv["lineStart"])}-${String(edgeEv["lineEnd"])}`;
  return { sourceId: source.id, sourceLocator, sourceDigest: rawHex };
}

function parseHttpUrl(raw: unknown): URL | undefined {
  if (!nonBlank(raw)) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

async function computeExternalBinding(source: Node, edgeEv: Data): Promise<Data | undefined> {
  const url = externalTypes.has(source.entityType) ? parseHttpUrl(edgeEv["url"]) : undefined;
  if (!url || !nonBlank(edgeEv["quote"]) || !isHex64(edgeEv["digest"])) return undefined;
  const qd = await sha256(normText(edgeEv["quote"]));
  if (qd !== edgeEv["digest"].toLowerCase()) return undefined;
  return { sourceId: source.id, sourceLocator: `external:${url.href}`, sourceDigest: qd };
}

// Step 1 forbids statement -> statement grounding chains to avoid transitive cascades.
const isAcceptedDecision = (source: Node): boolean => source.entityType === "adr" && source["status"] === "accepted";

async function computeDecisionBinding(source: Node, sourceRaw: Data): Promise<Data | undefined> {
  const srcApproval = asData(asData(sourceRaw["fact"])["ownerApproval"]);
  if (!isAcceptedDecision(source) || typeof source["version"] !== "number") return undefined;
  if (srcApproval["version"] !== source["version"]) return undefined;
  const td = await sha256(normText(decisionText(source)));
  const saved = srcApproval["textDigest"];
  if (!isHex64(saved) || saved.toLowerCase() !== td) return undefined;
  return { sourceId: source.id, sourceLocator: `decision:${source.id}@${String(source["version"])}`, sourceDigest: td };
}

async function computeGroundBinding(source: Node, sourceRaw: Data, edgeEv: Data): Promise<Data | undefined> {
  return (
    (await computeFileBinding(source, edgeEv)) ??
    (await computeDecisionBinding(source, sourceRaw)) ??
    (await computeExternalBinding(source, edgeEv))
  );
}

async function verifySourceBinding(source: Node, sourceRaw: Data, edgeEv: Data, approval: Data): Promise<boolean> {
  const locator = approval["sourceLocator"];
  const digest = approval["sourceDigest"];
  if (!nonBlank(locator) || !isHex64(digest)) return false;
  const computed = await computeGroundBinding(source, sourceRaw, edgeEv);
  return Boolean(
    computed &&
    computed["sourceId"] === source.id &&
    computed["sourceLocator"] === locator &&
    computed["sourceDigest"] === digest.toLowerCase(),
  );
}
function safeBinding(approval: Data): Data | undefined {
  const sourceId = approval["sourceId"];
  const sourceLocator = approval["sourceLocator"];
  const sourceDigest = approval["sourceDigest"];
  if (!nonBlank(sourceId) || !nonBlank(sourceLocator) || !isHex64(sourceDigest)) return undefined;
  const out: Record<string, unknown> = { sourceId, sourceLocator, sourceDigest: sourceDigest.toLowerCase() };
  for (const k of ["entityId", "fragmentField", "fragmentId", "fragmentDigest"]) {
    if (nonBlank(approval[k])) out[k] = approval[k];
  }
  return out;
}
async function approvalHeaderValid(v: Data, approval: Data): Promise<boolean> {
  if (v["acceptance"] !== "accepted" || v["freshness"] !== "fresh") return false;
  if (typeof v["version"] !== "number" || approval["version"] !== v["version"]) return false;
  const td = approval["textDigest"];
  return isHex64(td) && td.toLowerCase() === (await sha256(normText(decisionText(v))));
}
const isMatchingGroundEdge = (edge: Edge, id: string, targetId: string): boolean =>
  edge.active && edge.relationType === "grounded-in" && edge.fromId === id && edge.toId === targetId;

async function matchesAnyGroundEdge(
  edges: readonly Edge[],
  id: string,
  targetId: string,
  source: Node,
  sourceRaw: Data,
  approval: Data,
): Promise<boolean> {
  for (const edge of edges) {
    if (
      isMatchingGroundEdge(edge, id, targetId) &&
      (await verifySourceBinding(source, sourceRaw, asData(edge["evidence"]), approval))
    ) {
      return true;
    }
  }
  return false;
}

async function extractVerifiedCandidate(
  raw: unknown,
): Promise<{ id: string; binding: Data; approval: Data } | undefined> {
  const fact = asData(asData(raw)["fact"]);
  const v = asData(fact["value"]);
  const approval = asData(fact["ownerApproval"]);
  const id = v["id"];
  if (typeof id !== "string" || !(await approvalHeaderValid(v, approval))) return undefined;
  const binding = safeBinding(approval);
  return binding ? { id, binding, approval } : undefined;
}

async function verifiedApproval(
  raw: unknown,
  edgesByStmt: ReadonlyMap<string, readonly Edge[]>,
  srcNodes: ReadonlyMap<string, Node>,
  srcRaws: ReadonlyMap<string, Data>,
): Promise<{ id: string; binding: Data } | undefined> {
  const candidate = await extractVerifiedCandidate(raw);
  if (!candidate) return undefined;
  const { id, binding, approval } = candidate;
  const targetId = String(binding["sourceId"]);
  const [source, sourceRaw] = [srcNodes.get(targetId), srcRaws.get(targetId)];
  if (!source || !sourceRaw) return undefined;
  const ok = await matchesAnyGroundEdge(edgesByStmt.get(id) ?? [], id, targetId, source, sourceRaw, approval);
  return ok ? { id, binding } : undefined;
}
async function loadRawNodesByIds(a: Access, ids: readonly string[]): Promise<Map<string, Data>> {
  const out = new Map<string, Data>();
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 200) {
    const page = await a.graph.read(
      a.scope,
      { ids: uniq.slice(i, i + 200).map((id) => `node:${id}`), includeJustifications: true, limit: 200 },
      a.signal,
    );
    for (const raw of page.items) {
      const id = asData(asData(asData(raw)["fact"])["value"])["id"];
      if (typeof id === "string") out.set(id, asData(raw));
    }
  }
  return out;
}
async function loadApprovalContext(a: Access, rows: readonly Data[]) {
  const edgesByStmt = new Map<string, Edge[]>();
  const srcIds = new Set<string>();
  for (const raw of rows) {
    const v = asData(asData(raw)["fact"])["value"];
    const approval = asData(asData(asData(raw)["fact"])["ownerApproval"]);
    const id = asData(v)["id"];
    if (typeof id !== "string" || !nonBlank(approval["sourceId"])) continue;
    srcIds.add(approval["sourceId"]);
    const snap = await snapshot(a, { edgeEndpointId: id });
    edgesByStmt.set(id, [...snap.edges.values()]);
  }
  const srcNodes = await sourceNodes(a, [...srcIds]);
  const srcRaws = await loadRawNodesByIds(a, [...srcIds]);
  return { edgesByStmt, srcNodes, srcRaws };
}
export async function ownerApprovalBindings(a: Access, ids: readonly string[]): Promise<Map<string, Data>> {
  const result = new Map<string, Data>();
  const uniq = [...new Set(ids)];
  const rows: Data[] = [];
  for (let i = 0; i < uniq.length; i += 200) {
    const page = await a.graph.read(
      a.scope,
      { ids: uniq.slice(i, i + 200).map((id) => `node:${id}`), includeJustifications: true, limit: 200 },
      a.signal,
    );
    for (const raw of page.items) rows.push(asData(raw));
  }
  const { edgesByStmt, srcNodes, srcRaws } = await loadApprovalContext(a, rows);
  for (const raw of rows) {
    const verified = await verifiedApproval(raw, edgesByStmt, srcNodes, srcRaws);
    if (verified) result.set(verified.id, verified.binding);
  }
  return result;
}
export async function ownerApprovedIds(a: Access, ids: readonly string[]): Promise<Set<string>> {
  return new Set((await ownerApprovalBindings(a, ids)).keys());
}
async function enrichOutgoingEdge(
  e: Edge,
  nodeId: string,
  nodes: ReadonlyMap<string, Node>,
  raws: ReadonlyMap<string, Data>,
  allowed: ReadonlySet<string>,
) {
  const peer = nodes.get(other(e, nodeId));
  if (!canRead(allowed, peer) || !peer) return restricted;
  const enriched = enrichEdgeLabel(e, peer);
  if (e.relationType !== "grounded-in" || e.fromId !== nodeId || !e.active) return enriched;
  const raw = raws.get(peer.id);
  const approvalBinding = raw ? await computeGroundBinding(peer, raw, asData(e["evidence"])) : undefined;
  return approvalBinding ? { ...enriched, approvalBinding } : enriched;
}
export async function details(a: Access, rows: readonly { node: Node; edges: readonly Edge[] }[]) {
  const nodes = await sourceNodes(
    a,
    rows.flatMap(({ node, edges }) => edges.map((e) => other(e, node.id))),
  );
  const allowed = visibleTypes(a, [...nodes.values()]);
  const groundIds = rows.flatMap(({ node, edges }) =>
    edges
      .filter(
        (e) =>
          e.active && e.relationType === "grounded-in" && e.fromId === node.id && canRead(allowed, nodes.get(e.toId)),
      )
      .map((e) => e.toId),
  );
  const groundRaws = groundIds.length ? await loadRawNodesByIds(a, groundIds) : new Map<string, Data>();
  const bindings = await ownerApprovalBindings(
    a,
    rows.map(({ node }) => node.id),
  );
  const safeIn = (e: Edge, id: string) => {
    const peer = nodes.get(other(e, id));
    return canRead(allowed, peer) ? enrichEdgeLabel(e, peer) : restricted;
  };
  return Promise.all(
    rows.map(async ({ node, edges }) => {
      const binding = bindings.get(node.id);
      const outgoing = await Promise.all(
        edges
          .filter((e) => e.fromId === node.id)
          .map((e) => enrichOutgoingEdge(e, node.id, nodes, groundRaws, allowed)),
      );
      return {
        entity: publicNode({
          ...node,
          ownerApproved: Boolean(binding),
          ...(binding ? { ownerApprovalBinding: binding } : {}),
        }),
        outgoing,
        incoming: edges.filter((e) => e.toId === node.id).map((e) => safeIn(e, node.id)),
      };
    }),
  );
}
