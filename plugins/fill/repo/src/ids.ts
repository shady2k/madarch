import { createHash } from "node:crypto";
import type { FillEvidence } from "@madarch/contract-fill";

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function entityId(prefix: string, key: readonly unknown[]): string {
  return `${prefix}-${sha256Hex(JSON.stringify(key))}`;
}

export function edgeId(relationType: string, fromId: string, toId: string): string {
  return `rel-${sha256Hex(JSON.stringify([relationType, fromId, toId]))}`;
}

export function makeEvidence(
  source: string,
  relPath: string,
  lineStart: number,
  lineEnd: number,
  commitSha: string,
  digest: string,
  verifiedAt: string,
): FillEvidence {
  return { source, path: relPath, lineStart, lineEnd, commitSha, digest, verifiedAt };
}
