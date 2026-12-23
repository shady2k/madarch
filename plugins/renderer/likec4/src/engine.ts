import { LikeC4 } from "likec4";
import type { RenderDiagnostic } from "@madarch/contract-renderer";

interface LikeC4EngineResult {
  readonly ok: boolean;
  readonly model?: unknown;
  readonly diagnostics: readonly RenderDiagnostic[];
}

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
