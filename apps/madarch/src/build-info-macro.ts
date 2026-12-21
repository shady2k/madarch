import path from "node:path";

const BUILD_SHA_RE = /^[0-9a-f]{7,40}$/i;

function normalizeBuildSha(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && BUILD_SHA_RE.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
}

export function buildShaOption(): { readonly buildSha?: string } {
  const fromEnv = normalizeBuildSha(process.env.MADARCH_BUILD_SHA);
  if (fromEnv) return { buildSha: fromEnv };
  const root = path.resolve(import.meta.dirname, "../../..");
  try {
    const proc = Bun.spawnSync(["git", "rev-parse", "--short=7", "HEAD"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) return {};
    const sha = normalizeBuildSha(proc.stdout.toString("utf8"));
    return sha ? { buildSha: sha } : {};
  } catch {
    return {};
  }
}
