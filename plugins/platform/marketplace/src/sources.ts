import type { MarketplaceFiles } from "@madarch/contract-marketplace-files";

export interface ExternalSource {
  readonly id: string;
  readonly url: string;
  readonly label: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

export function readLocalIndex(url: string, files: MarketplaceFiles): unknown {
  return files.readJson(files.localPath(url));
}

export function readSources(file: string | undefined, files: MarketplaceFiles): ExternalSource[] {
  if (!file || !files.exists(file)) return [];
  const raw = files.readJson(file);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> => isRecord(item) && Boolean(str(item.id)) && Boolean(str(item.url)),
    )
    .map((item) => Object.freeze({ id: str(item.id), url: str(item.url), label: str(item.label) || str(item.id) }));
}

export function writeSources(
  file: string | undefined,
  sources: readonly ExternalSource[],
  files: MarketplaceFiles,
): void {
  if (!file) return;
  files.writeJson(file, sources);
}
