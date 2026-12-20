import { createHash } from "node:crypto";
import type { FillEvidence } from "@madarch/contract-fill";
import type { SourceCommit, SourceFile, SourceSnapshot } from "@madarch/contract-source";

export const sha256Hex = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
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

export interface RepoMeta {
  readonly name: string;
  readonly commitSha: string;
  readonly defaultBranch: string | null;
  readonly url: string | null;
  readonly files: readonly SourceFile[];
  readonly commits: readonly SourceCommit[];
}
export function repoMeta(snapshot: SourceSnapshot | undefined, maxCommits: number): RepoMeta {
  if (!snapshot) throw new Error("Missing fill source snapshot");
  return {
    name: snapshot.repository,
    commitSha: snapshot.commitSha ?? "working-tree",
    defaultBranch: snapshot.defaultBranch ?? null,
    url: snapshot.url ?? null,
    files: snapshot.files,
    commits: (snapshot.commits ?? []).slice(0, maxCommits),
  };
}
