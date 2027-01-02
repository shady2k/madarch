import { LikeC4 } from "likec4";
import type { RenderDiagnostic } from "@madarch/contract-renderer";

type LayoutedModel = Awaited<ReturnType<Awaited<ReturnType<typeof LikeC4.fromSource>>["layoutedModel"]>>;
type LikeC4EngineResult =
  | { readonly ok: true; readonly model: LayoutedModel["$data"]; readonly diagnostics: readonly RenderDiagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly RenderDiagnostic[] };

function mapErrors(errors: readonly { readonly message: string }[]): RenderDiagnostic[] {
  return errors.map((item) =>
    Object.freeze({
      severity: "error" as const,
      code: "LIKEC4_SYNTAX_ERROR",
      message: item.message,
    }),
  );
}

export async function renderLikeC4Model(source: string): Promise<LikeC4EngineResult> {
  const instance = await LikeC4.fromSource(source, { logger: false, printErrors: false, throwIfInvalid: false });
  try {
    const errors = instance.getErrors();
    if (errors.length > 0) {
      return { ok: false, diagnostics: mapErrors(errors) };
    }
    const layouted = await instance.layoutedModel();
    return { ok: true, model: layouted.$data, diagnostics: [] };
  } finally {
    await instance.dispose();
  }
}
