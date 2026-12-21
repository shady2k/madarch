import type { FillEvidence } from "@madarch/contract-fill";
import { sourcePathForConsumer, type SourceSnapshot } from "@madarch/contract-source";

export interface MarkdownFile {
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly lines: number;
}

export interface MarkdownRepo {
  readonly sourceName: string;
  readonly commitSha: string;
  readonly files: readonly MarkdownFile[];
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

export function readMarkdownRepo(snapshot: SourceSnapshot | undefined, signal: AbortSignal): MarkdownRepo {
  if (!snapshot) throw new Error("Missing fill source snapshot");
  const files = snapshot.files.flatMap((file) => {
    signal.throwIfAborted();
    if (file.binary || !sourcePathForConsumer(file.path, "markdown")) return [];
    return [{ ...file, lines: file.content.split("\n").length }];
  });
  return { sourceName: snapshot.repository, commitSha: snapshot.commitSha ?? "working-tree", files };
}
