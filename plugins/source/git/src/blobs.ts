import { createHash } from "node:crypto";
import {
  includesSourcePath,
  sourcePathForConsumer,
  type SourceFile,
  type SourceSelection,
} from "@madarch/contract-source";
import { git } from "./git-io.ts";

type Blob = { oid: string; size: number; path: string };
const batchBudget = 16 * 1024 * 1024;
const frameOverhead = 128;

function blobsFromTree(tree: Buffer, selection: SourceSelection): Blob[] {
  return tree
    .toString("utf8")
    .split("\0")
    .flatMap((entry) => {
      const match = /^100(?:644|755) blob ([0-9a-f]+) +([0-9]+)\t([^]+)$/.exec(entry);
      if (!match) return [];
      const [, oid, rawSize, path] = match;
      if (!oid || !path || !includesSourcePath(path, selection)) return [];
      if (selection.consumers && !selection.consumers.some((consumer) => sourcePathForConsumer(path, consumer)))
        return [];
      const size = Number(rawSize);
      if (!Number.isSafeInteger(size)) throw new Error("Invalid Git blob size");
      return [{ oid, size, path }];
    });
}

function* batches(blobs: readonly Blob[]): Iterable<{ group: Blob[]; byteLimit: number }> {
  let group: Blob[] = [];
  let byteLimit = 0;
  for (const blob of blobs) {
    const bytes = blob.size + frameOverhead;
    if (group.length && byteLimit + bytes > batchBudget) {
      yield { group, byteLimit };
      group = [];
      byteLimit = 0;
    }
    group.push(blob);
    byteLimit += bytes;
  }
  if (group.length) yield { group, byteLimit };
}

function decodeBatch(data: Buffer, group: readonly Blob[], signal: AbortSignal): SourceFile[] {
  let offset = 0;
  return group.map(({ oid, size, path }) => {
    signal.throwIfAborted();
    const end = data.indexOf(10, offset);
    const next = end + 1 + size;
    if (end < 0 || data.toString("ascii", offset, end) !== `${oid} blob ${String(size)}` || data[next] !== 10)
      throw new Error("Invalid Git blob snapshot");
    const bytes = data.subarray(end + 1, next);
    const binary = bytes.subarray(0, 4096).includes(0);
    offset = next + 1;
    return Object.freeze({
      path,
      content: binary ? "" : bytes.toString("utf8"),
      bytes: size,
      binary,
      digest: createHash("sha256").update(bytes).digest("hex"),
    });
  });
}

export async function readFiles(
  root: string,
  commitSha: string,
  selection: SourceSelection,
  signal: AbortSignal,
): Promise<readonly SourceFile[]> {
  if (selection.consumers?.length === 0) return [];
  const exact = selection.exactPath;
  const pathspec = exact === undefined ? [] : ["--", `:(literal)${exact}`];
  const tree = await git(root, ["ls-tree", exact === undefined ? "-rzl" : "-zl", commitSha, ...pathspec], signal);
  const blobs = blobsFromTree(tree, selection);
  const files: SourceFile[] = [];
  for (const { group, byteLimit } of batches(
    exact === undefined ? blobs : blobs.filter(({ path, size }) => path === exact && size <= 1024 * 1024),
  )) {
    const data = await git(
      root,
      ["cat-file", "--batch"],
      signal,
      group.map(({ oid }) => `${oid}\n`).join(""),
      byteLimit,
    );
    files.push(...decodeBatch(data, group, signal));
  }
  return Object.freeze(files);
}
