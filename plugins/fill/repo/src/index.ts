import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildRepoBatch } from "./builder.ts";
import type { RepoKinds, RepoRelations } from "./code.ts";
import { readRepoMeta } from "./git.ts";
export const fillRepo: ServiceToken<FillProducer> = { name: "fill.producer.repo", version: "1.0.0" };
interface FillRepoOptions {
  readonly kinds: RepoKinds;
  readonly relations: RepoRelations;
  readonly maxCommits?: number;
}
export function createFillRepo(options: FillRepoOptions): Plugin {
  const kinds = Object.freeze({ ...options.kinds });
  const relations = Object.freeze({ ...options.relations });
  const maxCommits = options.maxCommits ?? 200;
  const producer: FillProducer = {
    id: "repo",
    name: "Repository & Code Extractor",
    mode: "deterministic",
    coverage: "full",
    produces: Object.freeze([kinds.repository, kinds.directory, kinds.file, kinds.module, kinds.symbol, kinds.person]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const meta = readRepoMeta(input.source, maxCommits);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(
        buildRepoBatch(meta, kinds, relations, input.validFrom ?? now, now, input.source.revision, ctx.signal),
      );
    },
  };
  Object.freeze(producer);
  return {
    manifest: { id: "fill.repo", requires: [], provides: [fillRepo.name] },
    setup(ctx) {
      ctx.provide(fillRepo, producer);
    },
  };
}
