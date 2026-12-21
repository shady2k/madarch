import { fillWorkerContext } from "@madarch/plugin-fill-sandbox";
import type { FillProducerInput } from "@madarch/contract-fill";
import type { SourceSnapshot } from "@madarch/contract-source";
import { createKernel } from "@madarch/kernel";
import { createFillRepo, fillRepo } from "@madarch/plugin-fill-repo";
import { createFillMarkdown, fillMarkdown } from "@madarch/plugin-fill-markdown";
import { createFillDbSchema, fillDbSchema } from "@madarch/plugin-fill-db-schema";
import {
  DB_SCHEMA_KINDS,
  MARKDOWN_KINDS,
  REPO_KINDS,
  moduleFolderRelation,
  writesTableRelation,
} from "./fill-kinds.ts";

function extractor(id: string) {
  switch (id) {
    case "repo":
      return [
        fillRepo,
        createFillRepo({ kinds: REPO_KINDS, relations: { moduleFolder: moduleFolderRelation } }),
      ] as const;
    case "markdown":
      return [fillMarkdown, createFillMarkdown({ kinds: MARKDOWN_KINDS })] as const;
    case "db-schema":
      return [
        fillDbSchema,
        createFillDbSchema({ kinds: DB_SCHEMA_KINDS, relations: { writesTable: writesTableRelation } }),
      ] as const;
    default:
      throw new Error("Unknown isolated fill worker");
  }
}

export async function runWorker(): Promise<void> {
  const request = (await Bun.stdin.json()) as {
    id: string;
    input: FillProducerInput;
    snapshot: SourceSnapshot;
    now: string;
  };
  const [token, plugin] = extractor(request.id);
  const kernel = createKernel({
    plugins: [plugin],
    grants: { [plugin.manifest.id]: { read: [], provide: [token.name] } },
  });
  try {
    await kernel.start();
    const context = fillWorkerContext(request.snapshot, request.now);
    const batch = await kernel.use(token, (producer) => producer.run(request.input, context));
    console.log(JSON.stringify(batch));
  } finally {
    await kernel.stop();
  }
}
