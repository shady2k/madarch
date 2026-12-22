import * as H from "./harness.ts";
import { runAsyncPair, type LintFn } from "./tool-runners.ts";

const API = "packages/plugin-api/src";

export async function eslintPair(
  lint: LintFn,
  passCode: string,
  failCode: string,
  ruleId: string,
  line: number,
  rel = `${API}/f.ts`,
  passRel = rel,
): Promise<number> {
  return runAsyncPair(
    async () => H.assertBinPass(await lint(passRel, passCode), `${ruleId} pass`),
    async () => H.assertEslint(await lint(rel, failCode), rel, ruleId, line),
  );
}
const nodeGlobals =
  "export {};\ndeclare const global: { console: Console; process: { cwd(): string; stdout: { write(value: string): void }; stderr: { write(value: string): void } } };\n";

async function runGlobalConsolePairs(lint: LintFn, plugin: string, kernel: string): Promise<number> {
  const browser =
    "export {};\ndeclare const window: { console: Console; close(): void };\ndeclare const self: typeof window;\n";
  const allowed = browser + "window.close(); self.close();\n";
  const rule = "no-restricted-properties";
  return (
    (await eslintPair(
      lint,
      nodeGlobals + "global.process.cwd();\n",
      nodeGlobals + 'global["console"].info("event");\n',
      rule,
      3,
      kernel,
    )) +
    (await eslintPair(lint, allowed, browser + 'window.console.info("event");\n', rule, 4, plugin)) +
    (await eslintPair(lint, allowed, browser + 'self.console.info("event");\n', rule, 4, plugin)) +
    (await eslintPair(
      lint,
      "export {};\n",
      'const { console: output } = globalThis;\noutput.info("event");\n',
      rule,
      1,
      plugin,
    ))
  );
}

export async function runGlobalOutputPairs(lint: LintFn, plugin: string, kernel: string): Promise<number> {
  const bun =
    "export {};\ndeclare const globalThis: { Bun: { stdout: object; write(dest: string | object, data: string): Promise<number> } };\n";
  const allowed = nodeGlobals + "global.process.cwd();\n";
  const rule = "madarch/no-indirect-output";
  return (
    (await runGlobalConsolePairs(lint, plugin, kernel)) +
    (await eslintPair(lint, allowed, nodeGlobals + 'global.process.stderr.write("event");\n', rule, 3, kernel)) +
    (await eslintPair(
      lint,
      bun + 'await globalThis.Bun.write("report.txt", "event");\n',
      bun + 'await globalThis.Bun.write(globalThis.Bun.stdout, "event");\n',
      rule,
      3,
      plugin,
    )) +
    (await eslintPair(
      lint,
      allowed,
      nodeGlobals + 'const { stdout } = global.process;\nstdout.write("event");\n',
      rule,
      3,
      kernel,
    ))
  );
}
