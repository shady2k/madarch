const EDGE_RE = /^([a-z][a-z0-9_.-]*):([a-z0-9][a-z0-9._-]*):([a-z0-9][a-z0-9._-]*)$/i;
export const isRelation = (topic: string) => topic.startsWith("relation.");
type EdgeValue = string | number | boolean | null | undefined | readonly EdgeValue[] | { readonly [key: string]: EdgeValue };

const str = (v: EdgeValue) => (typeof v === "string" && v.trim() ? v : undefined);
function parseEdge(raw?: string) {
  const m = raw ? EDGE_RE.exec(raw.replace(/^edge:/, "")) : null;
  return m?.[1] && m[2] && m[3] ? { rel: m[1], fromId: m[2], toId: m[3] } : undefined;
}
function payloadEdge(raw: EdgeValue) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, EdgeValue>;
  const [rel, fromId, toId] = [str(p.relationType), str(p.fromId), str(p.toId)];
  return rel && fromId && toId ? { rel, fromId, toId } : undefined;
}
export const eventRelation = (item: { topic: string; payload?: unknown; summary?: string; entityId?: string }) =>
  isRelation(item.topic)
    ? (payloadEdge(item.payload as EdgeValue) ?? parseEdge(item.summary) ?? parseEdge(item.entityId))
    : undefined;
