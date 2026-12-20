import { createHash } from "node:crypto";
import type { FillEvidence } from "@madarch/contract-fill";
import { sourcePathForConsumer, type SourceSnapshot } from "@madarch/contract-source";

export interface SchemaFile {
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly isSql: boolean;
}

export interface SchemaRepo {
  readonly sourceName: string;
  readonly commitSha: string;
  readonly files: readonly SchemaFile[];
}

export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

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

export function readSchemaRepo(snapshot: SourceSnapshot | undefined, signal: AbortSignal): SchemaRepo {
  if (!snapshot) throw new Error("Missing fill source snapshot");
  const files = snapshot.files.flatMap((file) => {
    signal.throwIfAborted();
    if (file.binary || !sourcePathForConsumer(file.path, "db-schema")) return [];
    return [{ ...file, isSql: /\.sql$/i.test(file.path) }];
  });
  return { sourceName: snapshot.repository, commitSha: snapshot.commitSha ?? "working-tree", files };
}
