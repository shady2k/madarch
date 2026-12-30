import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildRepoBatch } from "./builder.ts";
import type { RepoKinds, RepoRelations } from "./code.ts";
import { repoMeta } from "./git.ts";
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
    locales: { en: { title: "Repository & Code Extractor" }, ru: { title: "Извлечение данных из репозитория и кода" } },
    capabilities: Object.freeze(["snapshot"]),
    coverage: "full",
    produces: Object.freeze([
      kinds.repository,
      kinds.directory,
      kinds.file,
      kinds.module,
      kinds.symbol,
      kinds.account,
      kinds.commit,
    ]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const meta = repoMeta(ctx.snapshot, maxCommits);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(buildRepoBatch(meta, kinds, relations, input.validFrom ?? now, now, ctx.signal));
    },
  };
  Object.freeze(producer);
  return {
    manifest: { version: "0.1.0", id: "fill.repo", requires: [], provides: [fillRepo] },
    setup(ctx) {
      ctx.provide(fillRepo, producer);
    },
  };
}
