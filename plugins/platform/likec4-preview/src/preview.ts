import type { OperationRegistry } from "@madarch/contract-operations";
import type { Renderer } from "@madarch/contract-renderer";
import { likec4PreviewInput } from "./preview.operation-schemas.ts";

export function registerPreview(registry: OperationRegistry, engine: Renderer) {
  const binding = { owner: "likec4-preview", prefix: "likec4" };
  return registry.register(
    {
      ...binding,
      operations: [
        {
          name: "likec4.preview",
          description: "Render a LikeC4 diagram preview",
          locales: { en: { title: "LikeC4 preview" }, ru: { title: "Предпросмотр LikeC4" } },
          permission: "diagram.read",
          scope: "workspace",
          mode: "read",
          inputSchema: likec4PreviewInput,
          async handler(input, context) {
            const { source } = input as { source: string };
            const result = await engine.render({ format: "likec4", source }, context.signal);
            if (result.status !== "ok" || result.mimeType !== "application/json" || !result.model) {
              throw new Error("LikeC4 rendering failed");
            }
            return { mimeType: result.mimeType, model: result.model };
          },
        },
      ],
    },
    binding,
  );
}
