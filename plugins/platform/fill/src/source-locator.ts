import type { FillBatch, FillEvidence } from "@madarch/contract-fill";
import type { SourceSnapshot } from "@madarch/contract-source";

function validCoordinates({ lineStart, lineEnd }: FillEvidence) {
  return Number.isSafeInteger(lineStart) && Number.isSafeInteger(lineEnd) && lineStart > 0 && lineEnd >= lineStart;
}

function indexDirectories(paths: Iterable<string>) {
  const directories = new Set<string>(["."]);
  for (const path of paths) {
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      directories.add(path.slice(0, slash));
    }
  }
  return directories;
}
function historicalPath(files: ReadonlySet<string> | undefined, path: string) {
  return Boolean(files && (path === "." || files.has(path)));
}
function assertLocator(evidence: FillEvidence, repository: string, present: boolean) {
  if (evidence.source !== repository || !validCoordinates(evidence) || !/^[a-f\d]{64}$/i.test(evidence.digest))
    throw new Error("Invalid source locator");
  if (!present) throw new Error("Source locator is outside the resolved snapshot");
}
function sourceIndex(snapshot: SourceSnapshot) {
  const files = new Map(snapshot.files.map((file) => [file.path, file.content.split("\n").length]));
  return {
    head: snapshot.commitSha ?? "working-tree",
    files,
    commits: new Map(snapshot.commits?.map((commit) => [commit.sha, new Set(commit.files)])),
    directories: indexDirectories(files.keys()),
  };
}
export function validateSourceLocators(batch: FillBatch, snapshot: SourceSnapshot | undefined) {
  if (!batch.intents.length) return;
  if (!snapshot) throw new Error("Fill requires a source snapshot");
  const { head, files, commits, directories } = sourceIndex(snapshot);
  for (const { evidence } of batch.intents) {
    const { commitSha, path, lineEnd } = evidence;
    const current = commitSha === head && (directories.has(path) || lineEnd <= (files.get(path) ?? 0));
    const historical = commits.get(commitSha);
    assertLocator(evidence, snapshot.repository, current || historicalPath(historical, path));
  }
}
