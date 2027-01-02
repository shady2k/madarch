import {
  publicGraphTitle,
  graphRow,
  type Graph,
  type GraphRow,
  type GraphValue,
  type Query,
  type Scope,
} from "@madarch/contract-graph";
import { z } from "zod";
import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";
import {
  enrichEdgeLabel,
  fragmentReferenceEntry,
  isEntityPublished,
  readSnapshot,
  type Edge,
  type FragmentReferenceEntry,
  type Node,
} from "@madarch/entity-runtime";
import { schema } from "./schema.ts";
import { sourceFact, type SourceApproval, type SourceFact } from "./source-fact.ts";
export type Data = GraphRow;
export const object = (v: GraphValue | undefined): v is Data =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const requiredRecord = graphRow.catch(() => {
  throw new Error("Expected object");
});
export const record = requiredRecord.parse.bind(requiredRecord);
export function evidenceRecord(value: Parameters<typeof graphRow.safeParse>[0]): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return record(value);
}
const isNonBlank = (value: GraphValue | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;
const nonBlank = z.string().refine(isNonBlank);
const requiredString = nonBlank.catch(() => {
  throw new Error("Expected non-empty string");
});
export const string = requiredString.parse.bind(requiredString);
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
export const publicNode = (n: Node | Data) => {
  const result = record(Object.fromEntries(keys.filter((k) => Object.hasOwn(n, k)).map((k) => [k, n[k]])));
  const title = result.title ?? result.name;
  return typeof title === "string" ? { ...result, title: publicGraphTitle("statement", title, result.text) } : result;
};
function readDigest(row: Data, field: "textDigest" | "digest" | "sourceDigest"): string | undefined {
  const value = row[field];
  return typeof value === "string" && /^[a-f\d]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}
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
function decisionText({ text, decision, title }: Node | SourceFact["value"]): string {
  const content = nonBlank.safeParse(text);
  if (content.success) return content.data;
  const fallback = nonBlank.safeParse(decision);
  return fallback.success ? fallback.data : typeof title === "string" ? title : "";
}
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
const kindConflicts = (evidence: Data, hasFile: boolean, hasExternal: boolean): boolean => {
  const rawKind = evidence["sourceKind"];
  if (rawKind == null) return false;
  if (typeof rawKind !== "string" || !allowedSourceKinds.has(rawKind)) return true;
  if (rawKind === "file") return hasExternal;
  if (rawKind === "external") return hasFile;
  return hasFile || hasExternal;
};

function hasMixedSourceEvidence(edgeEv: Data): boolean {
  const hasFile = hasAnyKey(edgeEv, fileEvidenceKeys);
  const hasExternal = hasAnyKey(edgeEv, externalEvidenceKeys);
  return (hasFile && hasExternal) || kindConflicts(edgeEv, hasFile, hasExternal);
}

const matchesVariant = (ev: Data, expected: ResolvedGroundKind): boolean =>
  !hasMixedSourceEvidence(ev) && (ev["sourceKind"] == null || ev["sourceKind"] === expected);
const isHumanCreated = (fact: SourceFact, source: Node): boolean =>
  fact["ownerCreated"] === true && source["fillMode"] !== "agent" && source["authorKind"] !== "agent";
const hasOwnerTextApproval = async (fact: SourceFact, source: Node): Promise<boolean> => {
  const approval = fact.ownerApproval;
  if (!approval) return false;
  const saved = readDigest(approval, "textDigest");
  if (typeof source["version"] !== "number" || approval["version"] !== source["version"] || !saved) {
    return false;
  }
  return saved === (await sha256(normText(decisionText(source))));
};
const isFileLikeEntity = (source: Node): boolean => source.entityType === "document" || source.entityType === "note";

async function isTrustedFileLikeSource(source: Node, sourceFactRow: SourceFact): Promise<boolean> {
  if (source["fillMode"] === "deterministic") return true;
  if (!isFileLikeEntity(source)) return false;
  return isHumanCreated(sourceFactRow, source) || (await hasOwnerTextApproval(sourceFactRow, source));
}

type ResolvedGroundKind = "file" | "external" | "decision" | "quote";
type ComputedGround = Readonly<{
  resolvedKind: ResolvedGroundKind;
  resolvedEvidence: Data;
  approvalBinding: GroundBinding;
}>;

function readMatchingFileLocator(edgeEv: Data, srcEv: Data) {
  const { source, path, commitSha, lineStart, lineEnd } = edgeEv;
  if (!isNonBlank(source) || !isNonBlank(path) || !isNonBlank(commitSha)) return undefined;
  const anchor = { source, path, commitSha };
  if (!Object.entries(anchor).every(([key, value]) => value === srcEv[key])) return undefined;
  if (!isSafeLine(lineStart) || !isSafeLine(lineEnd)) return undefined;
  return { ...anchor, lineStart, lineEnd };
}

const isSafeLine = (line: GraphValue | undefined): line is number =>
  typeof line === "number" && Number.isSafeInteger(line);
const lineNumber = z.number().refine(isSafeLine);

async function matchesFileSlice(source: Node, start: number, end: number, target: string): Promise<string | undefined> {
  for (const field of ["content", "code", "body", "text"]) {
    const raw = source[field];
    const slice = typeof raw === "string" ? lineSlice(raw, start, end) : undefined;
    if (!slice?.trim()) continue;
    const rawHex = await sha256(slice);
    const normHex = await sha256(normText(slice));
    if (rawHex === target || normHex === target) return rawHex;
  }
  return undefined;
}

const readFileDigest = (edgeEv: Data): string | undefined =>
  matchesVariant(edgeEv, "file") && !hasAnyKey(edgeEv, externalEvidenceKeys) ? readDigest(edgeEv, "digest") : undefined;

async function computeFileBinding(
  source: Node,
  sourceFactRow: SourceFact,
  edgeEv: Data,
): Promise<ComputedGround | undefined> {
  const targetDigest = readFileDigest(edgeEv);
  if (!targetDigest) return undefined;
  const anchor = graphRow.safeParse(source["evidence"]);
  if (!anchor.success) return undefined;
  const srcEv = anchor.data;
  if (!(await isTrustedFileLikeSource(source, sourceFactRow))) return undefined;
  const locator = readMatchingFileLocator(edgeEv, srcEv);
  if (!locator) return undefined;
  const offset = lineNumber.safeParse(source["sourceLineStart"] ?? srcEv["lineStart"]);
  if (!offset.success) return undefined;
  const { source: origin, path, commitSha, lineStart, lineEnd } = locator;
  const rawHex = await matchesFileSlice(source, lineStart - offset.data, lineEnd - offset.data, targetDigest);
  if (!rawHex) return undefined;
  const sourceLocator = `file:${origin}|${path}|${commitSha}|${String(lineStart)}-${String(lineEnd)}`;
  return {
    resolvedKind: "file",
    resolvedEvidence: locator,
    approvalBinding: { sourceId: source.id, sourceLocator, sourceDigest: rawHex },
  };
}

function parseHttpUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function readExternalEvidence(edgeEv: Data) {
  if (!matchesVariant(edgeEv, "external") || hasAnyKey(edgeEv, fileEvidenceKeys)) return undefined;
  const { url, quote } = edgeEv;
  const digest = readDigest(edgeEv, "digest");
  if (!isNonBlank(url) || !isNonBlank(quote) || !digest) return undefined;
  return { url, quote, digest };
}

async function computeExternalBinding(source: Node, edgeEv: Data): Promise<ComputedGround | undefined> {
  if (!externalTypes.has(source.entityType)) return undefined;
  const evidence = readExternalEvidence(edgeEv);
  if (!evidence) return undefined;
  const { quote, digest } = evidence;
  const url = parseHttpUrl(evidence.url);
  if (!url) return undefined;
  const qd = await sha256(normText(quote));
  if (qd !== digest) return undefined;
  return {
    resolvedKind: "external",
    resolvedEvidence: { url: url.href, quote },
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
  sourceFactRow: SourceFact,
  edgeEv: Data,
): Promise<ComputedGround | undefined> {
  if (!isPureDecisionEdge(edgeEv) || !isAcceptedDecision(source)) return undefined;
  if (!(await hasOwnerTextApproval(sourceFactRow, source))) return undefined;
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

async function computeQuoteBinding(source: Node): Promise<ComputedGround | undefined> {
  if (source.entityType !== "quote") return undefined;
  const text = nonBlank.safeParse(source["text"]);
  if (!text.success) return undefined;
  const resolvedEvidence: Record<string, string> = { text: text.data };
  for (const key of ["author", "context", "captureVia", "reportedBy"] as const) {
    const value = nonBlank.safeParse(source[key]);
    if (value.success) resolvedEvidence[key] = value.data;
  }
  return {
    resolvedKind: "quote",
    resolvedEvidence,
    approvalBinding: {
      sourceId: source.id,
      sourceLocator: `quote:${source.id}`,
      sourceDigest: await sha256(text.data),
    },
  };
}

async function computeGroundBinding(
  source: Node,
  sourceFactRow: SourceFact,
  edge: Edge,
): Promise<ComputedGround | undefined> {
  const edgeEv = edge["evidence"];
  if (edgeEv === "quote") {
    const quote = await computeQuoteBinding(source);
    if (quote) return quote;
  }
  const ev = evidenceRecord(edgeEv);
  if (hasMixedSourceEvidence(ev)) return undefined;
  return (
    (await computeFileBinding(source, sourceFactRow, ev)) ??
    (await computeDecisionBinding(source, sourceFactRow, ev)) ??
    (await computeExternalBinding(source, ev))
  );
}

type GroundBinding = {
  readonly sourceId: string;
  readonly sourceLocator: string;
  readonly sourceDigest: string;
  entityId?: string;
  fragmentField?: string;
  fragmentId?: string;
  fragmentDigest?: string;
};

async function verifySourceBinding(
  source: Node,
  sourceFactRow: SourceFact,
  edge: Edge,
  approval: GroundBinding,
): Promise<boolean> {
  const computed = await computeGroundBinding(source, sourceFactRow, edge);
  const binding = computed?.approvalBinding;
  return Boolean(
    binding &&
    binding.sourceId === source.id &&
    binding.sourceLocator === approval.sourceLocator &&
    binding.sourceDigest === approval.sourceDigest,
  );
}
function safeBinding(approval: SourceApproval): GroundBinding | undefined {
  const { sourceId, sourceLocator } = approval;
  const sourceDigest = readDigest(approval, "sourceDigest");
  if (!isNonBlank(sourceId) || !isNonBlank(sourceLocator) || !sourceDigest) return undefined;
  const out: GroundBinding = { sourceId, sourceLocator, sourceDigest };
  for (const key of ["entityId", "fragmentField", "fragmentId", "fragmentDigest"] as const) {
    const value = approval[key];
    if (isNonBlank(value)) out[key] = value;
  }
  return out;
}
async function approvalHeaderValid(v: SourceFact["value"], approval: SourceApproval): Promise<boolean> {
  if (v["acceptance"] !== "accepted" || v["freshness"] !== "fresh") return false;
  if (typeof v["version"] !== "number" || approval["version"] !== v["version"]) return false;
  const td = readDigest(approval, "textDigest");
  return td !== undefined && td === (await sha256(normText(decisionText(v))));
}
const isMatchingGroundEdge = (edge: Edge, id: string, targetId: string): boolean =>
  edge.active && edge.relationType === "grounded-in" && edge.fromId === id && edge.toId === targetId;

async function matchesAnyGroundEdge(
  edges: readonly Edge[],
  id: string,
  targetId: string,
  source: Node,
  sourceFactRow: SourceFact,
  approval: GroundBinding,
): Promise<boolean> {
  for (const edge of edges) {
    if (
      isMatchingGroundEdge(edge, id, targetId) &&
      (await verifySourceBinding(source, sourceFactRow, edge, approval))
    ) {
      return true;
    }
  }
  return false;
}

async function extractVerifiedCandidate(fact: SourceFact): Promise<{ id: string; binding: GroundBinding } | undefined> {
  const { value, ownerApproval: approval } = fact;
  if (!approval || !(await approvalHeaderValid(value, approval))) return undefined;
  const { id } = value;
  const binding = safeBinding(approval);
  return binding ? { id, binding } : undefined;
}

async function verifiedApproval(
  raw: SourceFact,
  edgesByStmt: ReadonlyMap<string, readonly Edge[]>,
  srcNodes: ReadonlyMap<string, Node>,
  srcFacts: ReadonlyMap<string, SourceFact>,
): Promise<{ id: string; binding: GroundBinding } | undefined> {
  const candidate = await extractVerifiedCandidate(raw);
  if (!candidate) return undefined;
  const { id, binding } = candidate;
  const targetId = binding.sourceId;
  const [source, sourceFactRow] = [srcNodes.get(targetId), srcFacts.get(targetId)];
  if (!source || !sourceFactRow) return undefined;
  const ok = await matchesAnyGroundEdge(edgesByStmt.get(id) ?? [], id, targetId, source, sourceFactRow, binding);
  return ok ? { id, binding } : undefined;
}
async function loadSourceFacts(a: Access, ids: readonly string[]): Promise<SourceFact[]> {
  const out: SourceFact[] = [];
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 200) {
    const page = await a.graph.read(
      a.scope,
      { ids: uniq.slice(i, i + 200).map((id) => `node:${id}`), includeJustifications: true, limit: 200 },
      a.signal,
    );
    for (const raw of page.items) {
      const fact = sourceFact.safeParse(raw);
      if (fact.success) out.push(fact.data);
    }
  }
  return out;
}
async function indexSourceFacts(a: Access, ids: readonly string[]): Promise<Map<string, SourceFact>> {
  const facts = await loadSourceFacts(a, ids);
  return new Map(facts.map((fact) => [fact.value.id, fact]));
}
async function loadApprovalContext(a: Access, rows: readonly SourceFact[]) {
  const edgesByStmt = new Map<string, Edge[]>();
  const srcIds = new Set<string>();
  for (const raw of rows) {
    const {
      value: { id },
      ownerApproval,
    } = raw;
    const sourceId = ownerApproval?.sourceId;
    if (!isNonBlank(sourceId)) continue;
    srcIds.add(sourceId);
    const snap = await snapshot(a, { edgeEndpointId: id });
    edgesByStmt.set(id, [...snap.edges.values()]);
  }
  const srcNodes = await sourceNodes(a, [...srcIds]);
  const srcFacts = await indexSourceFacts(a, [...srcIds]);
  return { edgesByStmt, srcNodes, srcFacts };
}
export async function ownerApprovalBindings(a: Access, ids: readonly string[]): Promise<Map<string, GroundBinding>> {
  const result = new Map<string, GroundBinding>();
  const rows = await loadSourceFacts(a, ids);
  const { edgesByStmt, srcNodes, srcFacts } = await loadApprovalContext(a, rows);
  for (const raw of rows) {
    const verified = await verifiedApproval(raw, edgesByStmt, srcNodes, srcFacts);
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
  raws: ReadonlyMap<string, SourceFact>,
  allowed: ReadonlySet<string>,
  descriptors: readonly OperationDescriptor[],
) {
  const peer = nodes.get(other(e, nodeId));
  if (!canRead(allowed, peer) || !peer) return restricted;
  if (e.relationType === "about" && !isSafeFragmentRefTarget(allowed, descriptors, peer)) return undefined;
  const enriched = enrichEdgeLabel(e, peer);
  if (!isActiveGroundEdge(e, nodeId)) return enriched;
  const raw = raws.get(peer.id);
  const computed = raw ? await computeGroundBinding(peer, raw, e) : undefined;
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

const statementFragmentRefs = fragmentReferenceEntry.array();

function parseFragmentRefsJson(raw: string) {
  try {
    return statementFragmentRefs.safeParse(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

export function readStatementFragmentRefs(fields: Data): FragmentReferenceEntry[] | undefined {
  const raw = fields["fragmentRefs"];
  if (raw == null || raw === "") return [];
  const result = typeof raw === "string" ? parseFragmentRefsJson(raw) : statementFragmentRefs.safeParse(raw);
  return result?.success ? result.data : undefined;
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
  const targetIds = nodes.flatMap((n) => (readStatementFragmentRefs(n) ?? []).map((r) => r.targetId));
  if (!targetIds.length) return [...nodes];
  const targets = await sourceNodes(a, targetIds);
  const descriptors = a.context.describeWorkspaceReads?.(publicationNames([...targets.values()])) ?? [];
  const allowed = new Set(descriptors.map((d) => d.name));
  return nodes.map((n) => {
    if (!Object.hasOwn(n, "fragmentRefs") || n["fragmentRefs"] == null) return n;
    const refs = readStatementFragmentRefs(n);
    if (!refs) return { ...n, fragmentRefs: null };
    const safe = refs.filter((r) => isSafeFragmentRefTarget(allowed, descriptors, targets.get(r.targetId)));
    return { ...n, fragmentRefs: safe.length ? JSON.stringify(safe) : null };
  });
}

function publicDetailNode(node: Node, binding: GroundBinding | undefined) {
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
  const groundFacts = groundIds.length ? await indexSourceFacts(a, groundIds) : new Map<string, SourceFact>();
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
          .map((e) => enrichOutgoingEdge(e, node.id, nodes, groundFacts, allowed, descriptors)),
      );
      return {
        entity: redactedEntities[idx] ?? publicNode(node),
        outgoing: outgoing.filter((edge) => edge !== undefined),
        incoming: edges.filter((e) => e.toId === node.id).map((e) => safeIn(e, node.id)),
      };
    }),
  );
}
