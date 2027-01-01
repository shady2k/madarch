import path from "node:path";
import { z } from "zod";
import type { createWeb } from "@madarch/plugin-web";

type PrebuiltUiAssets = NonNullable<Parameters<typeof createWeb>[0]["prebuilt"]>;

const prebuiltSlotSchema = z.enum(["renderer", "component", "page", "theme"]);
const prebuiltRefSchema = z.object({
  index: z.number().int().nonnegative(),
  slot: prebuiltSlotSchema,
  id: z.string(),
});
const prebuiltPayloadSchema = z
  .object({
    shell: z.string(),
    platformRuntime: z.string(),
    localization: z.string(),
    modules: z.array(z.string()),
    byKey: z.record(z.string(), prebuiltRefSchema),
    styles: z.record(z.string(), z.string()),
  })
  .refine((value) => Object.values(value.byKey).every((item) => item.index < value.modules.length));

function buildPrebuiltUi(): PrebuiltUiAssets | undefined {
  if (Bun.main !== "") return undefined;
  const root = path.resolve(import.meta.dirname, "../../..");
  const entry = path.join(import.meta.dirname, "main.ts");
  const proc = Bun.spawnSync([process.execPath, entry, "--collect-prebuilt-ui"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`UI asset bundling failed (exit ${String(proc.exitCode)}): ${proc.stderr.toString("utf8").trim()}`);
  }
  const parsed = prebuiltPayloadSchema.safeParse(JSON.parse(proc.stdout.toString("utf8")) as unknown);
  if (!parsed.success) throw new Error("UI asset bundling returned an invalid payload");
  return parsed.data;
}

export function prebuiltWebOption(): { readonly prebuilt?: PrebuiltUiAssets } {
  const prebuilt = buildPrebuiltUi();
  return prebuilt ? { prebuilt } : {};
}
