import * as H from "./harness.ts";

const API = "packages/plugin-api/src";

export function eslintPair(
  passCode: string,
  failCode: string,
  ruleId: string,
  line: number,
  rel = `${API}/f.ts`,
  passRel = rel,
): number {
  const args = ["--format", "json", "--max-warnings", "0"];
  return H.runPair(
    () =>
      H.withTempDir(H.copyBase({ [passRel]: passCode }), (d) =>
        H.assertBinPass(H.runBin("eslint", [passRel, ...args], d), `${ruleId} pass`),
      ),
    () =>
      H.withTempDir(H.copyBase({ [rel]: failCode }), (d) =>
        H.assertEslint(H.runBin("eslint", [rel, ...args], d), rel, ruleId, line),
      ),
  );
}
const nodeGlobals =
  "export {};\ndeclare const global: { console: Console; process: { cwd(): string; stdout: { write(value: string): void }; stderr: { write(value: string): void } } };\n";

function runGlobalConsolePairs(plugin: string, kernel: string): number {
  const browser =
    "export {};\ndeclare const window: { console: Console; close(): void };\ndeclare const self: typeof window;\n";
  const allowed = browser + "window.close(); self.close();\n";
  const rule = "no-restricted-properties";
  return (
    eslintPair(
      nodeGlobals + "global.process.cwd();\n",
      nodeGlobals + 'global["console"].info("event");\n',
      rule,
      3,
      kernel,
    ) +
    eslintPair(allowed, browser + 'window.console.info("event");\n', rule, 4, plugin) +
    eslintPair(allowed, browser + 'self.console.info("event");\n', rule, 4, plugin) +
    eslintPair("export {};\n", 'const { console: output } = globalThis;\noutput.info("event");\n', rule, 1, plugin)
  );
}

export function runGlobalOutputPairs(plugin: string, kernel: string): number {
  const bun =
    "export {};\ndeclare const globalThis: { Bun: { stdout: object; write(dest: string | object, data: string): Promise<number> } };\n";
  const allowed = nodeGlobals + "global.process.cwd();\n";
  const rule = "madarch/no-indirect-output";
  return (
    runGlobalConsolePairs(plugin, kernel) +
    eslintPair(allowed, nodeGlobals + 'global.process.stderr.write("event");\n', rule, 3, kernel) +
    eslintPair(
      bun + 'await globalThis.Bun.write("report.txt", "event");\n',
      bun + 'await globalThis.Bun.write(globalThis.Bun.stdout, "event");\n',
      rule,
      3,
      plugin,
    ) +
    eslintPair(allowed, nodeGlobals + 'const { stdout } = global.process;\nstdout.write("event");\n', rule, 3, kernel)
  );
}
