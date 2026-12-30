import type { Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import { enrichEdgeLabel, isEntityPublished, readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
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
const fileEvidenceKeys = ["source", "path", "commitSha", "lineStart", "lineEnd"];
const externalEvidenceKeys = ["url", "quote"];
const allowedSourceKinds = new Set(["file", "external", "decision"]);
const hasAnyKey = (ev: Data, keys: readonly string[]) => keys.some((key) => ev[key] !== undefined && ev[key] !== null);
const kindConflicts = (rawKind: unknown, hasFile: boolean, hasExternal: boolean): boolean => {
  if (rawKind == null) return false;
  if (typeof rawKind !== "string" || !allowedSourceKinds.has(rawKind)) return true;
  if (rawKind === "file") return hasExternal;
  if (rawKind === "external") return hasFile;
  return hasFile || hasExternal;
};

function hasMixedSourceEvidence(edgeEv: Data): boolean {
  const hasFile = hasAnyKey(edgeEv, fileEvidenceKeys);
  const hasExternal = hasAnyKey(edgeEv, externalEvidenceKeys);
  return (hasFile && hasExternal) || kindConflicts(edgeEv["sourceKind"], hasFile, hasExternal);
}

const matchesVariant = (ev: Data, expected: ResolvedGroundKind): boolean =>
  !hasMixedSourceEvidence(ev) && (ev["sourceKind"] == null || ev["sourceKind"] === expected);
const isHumanCreated = (fact: Data, source: Node): boolean =>
  fact["ownerCreated"] === true && source["fillMode"] !== "agent" && source["authorKind"] !== "agent";
const hasOwnerTextApproval = async (fact: Data, source: Node): Promise<boolean> => {
  const approval = asData(fact["ownerApproval"]);
  const saved = approval["textDigest"];
  if (typeof source["version"] !== "number" || approval["version"] !== source["version"] || !isHex64(saved)) {
    return false;
  }
  return saved.toLowerCase() === (await sha256(normText(decisionText(source))));
};
const isFileLikeEntity = (source: Node): boolean => source.entityType === "document" || source.entityType === "note";

async function isTrustedFileLikeSource(source: Node, sourceRaw: Data): Promise<boolean> {
  if (source["fillMode"] === "deterministic") return true;
  if (!isFileLikeEntity(source)) return false;
  const fact = asData(sourceRaw["fact"]);
  return isHumanCreated(fact, source) || (await hasOwnerTextApproval(fact, source));
}

type ResolvedGroundKind = "file" | "external" | "decision" | "quote";
type ComputedGround = Readonly<{
  resolvedKind: ResolvedGroundKind;
  resolvedEvidence: Data;
  approvalBinding: Data;
}>;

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

const readFileDigest = (edgeEv: Data): string | undefined =>
  matchesVariant(edgeEv, "file") && !hasAnyKey(edgeEv, externalEvidenceKeys) && isHex64(edgeEv["digest"])
    ? edgeEv["digest"].toLowerCase()
    : undefined;

async function computeFileBinding(source: Node, sourceRaw: Data, edgeEv: Data): Promise<ComputedGround | undefined> {
  const targetDigest = readFileDigest(edgeEv);
  if (!targetDigest) return undefined;
  const srcEv = asData(source["evidence"]);
  if (!(await isTrustedFileLikeSource(source, sourceRaw)) || !hasSameFileLocator(edgeEv, srcEv)) return undefined;
  const offset = source["sourceLineStart"] ?? srcEv["lineStart"];
  if (!Number.isSafeInteger(offset)) return undefined;
  const rawHex = await matchesFileSlice(source, edgeEv, Number(offset), targetDigest);
  if (!rawHex) return undefined;
  const sourceLocator = `file:${String(edgeEv["source"])}|${String(edgeEv["path"])}|${String(edgeEv["commitSha"])}|${String(edgeEv["lineStart"])}-${String(edgeEv["lineEnd"])}`;
  return {
    resolvedKind: "file",
    resolvedEvidence: {
      source: edgeEv["source"],
      path: edgeEv["path"],
      commitSha: edgeEv["commitSha"],
      lineStart: edgeEv["lineStart"],
      lineEnd: edgeEv["lineEnd"],
    },
    approvalBinding: { sourceId: source.id, sourceLocator, sourceDigest: rawHex },
  };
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

const isPureExternalEdge = (edgeEv: Data): boolean =>
  matchesVariant(edgeEv, "external") &&
  !hasAnyKey(edgeEv, fileEvidenceKeys) &&
  nonBlank(edgeEv["quote"]) &&
  isHex64(edgeEv["digest"]);

async function computeExternalBinding(source: Node, edgeEv: Data): Promise<ComputedGround | undefined> {
  if (!isPureExternalEdge(edgeEv)) return undefined;
  const url = externalTypes.has(source.entityType) ? parseHttpUrl(edgeEv["url"]) : undefined;
  if (!url) return undefined;
  const quote = edgeEv["quote"] as string;
  const qd = await sha256(normText(quote));
  if (qd !== (edgeEv["digest"] as string).toLowerCase()) return undefined;
  return {
    resolvedKind: "external",
    resolvedEvidence: { url: url.href, quote: edgeEv["quote"] },
    approvalBinding: { sourceId: source.id, sourceLocator: `external:${url.href}`, sourceDigest: qd },
  };
}

// Step 1 forbids statement -> statement grounding chains to avoid transitive cascades.
const isAcceptedDecision = (source: Node): boolean => source.entityType === "adr" && source["status"] === "accepted";

const isPureDecisionEdge = (edgeEv: Data): boolean =>
  matchesVariant(edgeEv, "decision") &&
  !hasAnyKey(edgeEv, fileEvidenceKeys) &&
  !hasAnyKey(edgeEv, externalEvidenceKeys);

async function computeDecisionBinding(
  source: Node,
  sourceRaw: Data,
  edgeEv: Data,
): Promise<ComputedGround | undefined> {
  if (!isPureDecisionEdge(edgeEv) || !isAcceptedDecision(source)) return undefined;
  if (!(await hasOwnerTextApproval(asData(sourceRaw["fact"]), source))) return undefined;
  const td = await sha256(normText(decisionText(source)));
  return {
    resolvedKind: "decision",
    resolvedEvidence: { sourceKind: "decision" },
    approvalBinding: {
      sourceId: source.id,
      sourceLocator: `decision:${source.id}@${String(source["version"])}`,
      sourceDigest: td,
    },
  };
}

async function computeQuoteBinding(source: Node, edgeEv: unknown): Promise<ComputedGround | undefined> {
  if (edgeEv !== "quote" || source.entityType !== "quote" || !nonBlank(source["text"])) return undefined;
  const resolvedEvidence: Record<string, unknown> = { text: source["text"] };
  for (const key of ["author", "context", "captureVia", "reportedBy"] as const) {
    if (nonBlank(source[key])) resolvedEvidence[key] = source[key];
  }
  return {
    resolvedKind: "quote",
    resolvedEvidence,
    approvalBinding: {
      sourceId: source.id,
      sourceLocator: `quote:${source.id}`,
      sourceDigest: await sha256(source["text"]),
    },
  };
}

async function computeGroundBinding(
  source: Node,
  sourceRaw: Data,
  edgeEv: unknown,
): Promise<ComputedGround | undefined> {
  const quote = await computeQuoteBinding(source, edgeEv);
  if (quote) return quote;
  const ev = asData(edgeEv);
  if (hasMixedSourceEvidence(ev)) return undefined;
  return (
    (await computeFileBinding(source, sourceRaw, ev)) ??
    (await computeDecisionBinding(source, sourceRaw, ev)) ??
    (await computeExternalBinding(source, ev))
  );
}

async function verifySourceBinding(source: Node, sourceRaw: Data, edgeEv: unknown, approval: Data): Promise<boolean> {
  const locator = approval["sourceLocator"];
  const digest = approval["sourceDigest"];
  if (!nonBlank(locator) || !isHex64(digest)) return false;
  const computed = await computeGroundBinding(source, sourceRaw, edgeEv);
  const binding = computed?.approvalBinding;
  return Boolean(
    binding &&
    binding["sourceId"] === source.id &&
    binding["sourceLocator"] === locator &&
    binding["sourceDigest"] === digest.toLowerCase(),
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
      (await verifySourceBinding(source, sourceRaw, edge["evidence"], approval))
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
const isActiveGroundEdge = (e: Edge, nodeId: string): boolean =>
  e.relationType === "grounded-in" && e.fromId === nodeId && e.active;

async function enrichOutgoingEdge(
  e: Edge,
  nodeId: string,
  nodes: ReadonlyMap<string, Node>,
  raws: ReadonlyMap<string, Data>,
  allowed: ReadonlySet<string>,
  descriptors: readonly OperationDescriptor[],
) {
  const peer = nodes.get(other(e, nodeId));
  if (!canRead(allowed, peer) || !peer) return restricted;
  if (e.relationType === "about" && !isSafeFragmentRefTarget(allowed, descriptors, peer)) return undefined;
  const enriched = enrichEdgeLabel(e, peer);
  if (!isActiveGroundEdge(e, nodeId)) return enriched;
  const raw = raws.get(peer.id);
  const computed = raw ? await computeGroundBinding(peer, raw, e["evidence"]) : undefined;
  return computed
    ? {
        ...enriched,
        resolvedKind: computed.resolvedKind,
        resolvedEvidence: computed.resolvedEvidence,
        approvalBinding: computed.approvalBinding,
      }
    : enriched;
}
const readableGroundTargetIds = (
  rows: readonly { node: Node; edges: readonly Edge[] }[],
  nodes: ReadonlyMap<string, Node>,
  allowed: ReadonlySet<string>,
) =>
  rows.flatMap(({ node, edges }) =>
    edges
      .filter(
        (e) =>
          e.active && e.relationType === "grounded-in" && e.fromId === node.id && canRead(allowed, nodes.get(e.toId)),
      )
      .map((e) => e.toId),
  );

function decodeRefsJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

const isValidOcc = (occ: unknown): boolean =>
  occ === undefined || (typeof occ === "number" && Number.isSafeInteger(occ) && occ >= 0);

function parseOneRawRef(item: unknown): { targetId: string; surface: string; occurrence?: number } | undefined {
  if (!object(item) || !nonBlank(item["targetId"]) || !nonBlank(item["surface"]) || !isValidOcc(item["occurrence"])) {
    return undefined;
  }
  const occ = item["occurrence"];
  return {
    targetId: item["targetId"].trim(),
    surface: item["surface"].trim(),
    ...(typeof occ === "number" ? { occurrence: occ } : {}),
  };
}

export function parseRawFragmentRefs(
  raw: unknown,
): { targetId: string; surface: string; occurrence?: number }[] | undefined {
  if (raw === undefined || raw === null || raw === "") return [];
  const arr = decodeRefsJson(raw);
  if (!Array.isArray(arr)) return undefined;
  const out: { targetId: string; surface: string; occurrence?: number }[] = [];
  for (const item of arr) {
    const parsed = parseOneRawRef(item);
    if (!parsed) return undefined;
    out.push(parsed);
  }
  return out;
}

const publicationNames = (nodes: readonly Node[]) => [
  ...new Set(nodes.flatMap((n) => [`${n.entityType}.get`, `${n.entityType}.list`])),
];
const publicationSchemaFor = (descriptors: readonly OperationDescriptor[], target: Node) => {
  if (target.entityType === "adr") {
    return {
      fields: { status: { type: "value-set-value" } },
      grounding: { blocks: [], publication: { field: "status", values: ["accepted"] } },
    };
  }
  const listOp = descriptors.find((d) => d.entityType === target.entityType && d.collection);
  const hasStatus = listOp
    ? Boolean(listOp.collection?.fieldKeys?.includes("status"))
    : Object.hasOwn(target, "status");
  return { fields: hasStatus ? { status: { type: "value-set-value" } } : {} };
};
const isSafeFragmentRefTarget = (
  allowed: ReadonlySet<string>,
  descriptors: readonly OperationDescriptor[],
  target: Node | undefined,
): boolean =>
  Boolean(target && canRead(allowed, target) && isEntityPublished(publicationSchemaFor(descriptors, target), target));

export async function redactFragmentRefsOnNodes(a: Access, nodes: readonly Data[]): Promise<Data[]> {
  const targetIds = nodes.flatMap((n) => (parseRawFragmentRefs(n["fragmentRefs"]) ?? []).map((r) => r.targetId));
  if (!targetIds.length) return [...nodes];
  const targets = await sourceNodes(a, targetIds);
  const descriptors = a.context.describeWorkspaceReads?.(publicationNames([...targets.values()])) ?? [];
  const allowed = new Set(descriptors.map((d) => d.name));
  return nodes.map((n) => {
    if (!Object.hasOwn(n, "fragmentRefs") || n["fragmentRefs"] == null) return n;
    const refs = parseRawFragmentRefs(n["fragmentRefs"]);
    if (!refs) return { ...n, fragmentRefs: null };
    const safe = refs.filter((r) => isSafeFragmentRefTarget(allowed, descriptors, targets.get(r.targetId)));
    return { ...n, fragmentRefs: safe.length ? JSON.stringify(safe) : null };
  });
}

function publicDetailNode(node: Node, binding: Data | undefined) {
  return publicNode({
    ...node,
    ownerApproved: Boolean(binding),
    ...(binding ? { ownerApprovalBinding: binding } : {}),
  });
}

export async function details(a: Access, rows: readonly { node: Node; edges: readonly Edge[] }[]) {
  const nodes = await sourceNodes(
    a,
    rows.flatMap(({ node, edges }) => edges.map((e) => other(e, node.id))),
  );
  const descriptors = a.context.describeWorkspaceReads?.(publicationNames([...nodes.values()])) ?? [];
  const allowed = new Set(descriptors.map((d) => d.name));
  const groundIds = readableGroundTargetIds(rows, nodes, allowed);
  const groundRaws = groundIds.length ? await loadRawNodesByIds(a, groundIds) : new Map<string, Data>();
  const bindings = await ownerApprovalBindings(
    a,
    rows.map(({ node }) => node.id),
  );
  const redactedEntities = await redactFragmentRefsOnNodes(
    a,
    rows.map(({ node }) => publicDetailNode(node, bindings.get(node.id))),
  );
  const safeIn = (e: Edge, id: string) => {
    const peer = nodes.get(other(e, id));
    return canRead(allowed, peer) ? enrichEdgeLabel(e, peer) : restricted;
  };
  return Promise.all(
    rows.map(async ({ node, edges }, idx) => {
      const outgoing = await Promise.all(
        edges
          .filter((e) => e.fromId === node.id)
          .map((e) => enrichOutgoingEdge(e, node.id, nodes, groundRaws, allowed, descriptors)),
      );
      return {
        entity: redactedEntities[idx] ?? publicNode(node),
        outgoing: outgoing.filter((edge) => edge !== undefined),
        incoming: edges.filter((e) => e.toId === node.id).map((e) => safeIn(e, node.id)),
      };
    }),
  );
}
