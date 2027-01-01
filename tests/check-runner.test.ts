import { expect, test } from "bun:test";
import { defaultSteps, runChecks, type CheckStep } from "../tools/check.ts";

function bunEval(code: string): string[] {
  return [process.execPath, "-e", code];
}

test("defaultSteps runs types once, both knip checks in parallel, and gates test on compile", () => {
  const steps = defaultSteps("/repo", "bun");
  const names = steps.map((s) => s.name);
  expect(names).toEqual([
    "lint",
    "compile",
    "gates",
    "types",
    "format",
    "unused-all",
    "unused-prod",
    "fixtures",
    "dependencies",
    "test",
  ]);
  const typesSteps = steps.filter((s) => s.name === "types" || s.cmd.includes("types"));
  expect(typesSteps).toHaveLength(1);
  expect(steps.find((s) => s.name === "unused-all")?.cmd).toContain("--include-entry-exports");
  expect(steps.find((s) => s.name === "unused-prod")?.cmd).toContain("--production");
  expect(steps.find((s) => s.name === "unused-prod")?.cmd).toContain("--strict");
  expect(steps.find((s) => s.name === "test")?.after).toEqual(["compile"]);
});

test("runs independent checks in parallel", async () => {
  const steps: CheckStep[] = [
    { name: "a", cmd: bunEval("await Bun.sleep(250); console.log('a')") },
    { name: "b", cmd: bunEval("await Bun.sleep(250); console.log('b')") },
    { name: "c", cmd: bunEval("await Bun.sleep(250); console.log('c')") },
  ];
  const started = performance.now();
  const { exitCode, results } = await runChecks(steps, { concurrency: 3 });
  const elapsed = performance.now() - started;
  expect(exitCode).toBe(0);
  expect(results).toHaveLength(3);
  expect(elapsed).toBeLessThan(650);
});

test("waits for dependency before launching dependent step", async () => {
  const order: string[] = [];
  const steps: CheckStep[] = [
    { name: "test", after: ["compile"], cmd: bunEval("console.log('test')") },
    { name: "compile", cmd: bunEval("await Bun.sleep(80); console.log('compile')") },
  ];
  const { exitCode, results } = await runChecks(steps, { concurrency: 2 });
  for (const r of results) order.push(r.name);
  expect(exitCode).toBe(0);
  expect(order).toEqual(["compile", "test"]);
});

test("fail-fast stops pending steps and returns the failing exit code", async () => {
  const steps: CheckStep[] = [
    { name: "boom", cmd: bunEval("await Bun.sleep(40); console.error('intentional failure'); process.exit(7)") },
    { name: "slow", cmd: bunEval("await Bun.sleep(2000); console.log('done')") },
    { name: "blocked", after: ["boom"], cmd: bunEval("console.log('should not run')") },
  ];
  const started = performance.now();
  const { exitCode, results } = await runChecks(steps, { concurrency: 2, failFast: true });
  const elapsed = performance.now() - started;
  expect(exitCode).toBe(7);
  expect(results.find((r) => r.name === "boom")?.output).toContain("intentional failure");
  expect(results.find((r) => r.name === "blocked")).toBeUndefined();
  expect(elapsed).toBeLessThan(1500);
});

test("keep-going runs independent steps and skips only dependents of failed step", async () => {
  const steps: CheckStep[] = [
    { name: "compile", cmd: bunEval("console.error('compile err'); process.exit(3)") },
    { name: "lint", cmd: bunEval("console.log('lint ok')") },
    { name: "test", after: ["compile"], cmd: bunEval("console.log('test')") },
  ];
  const { exitCode, results } = await runChecks(steps, { concurrency: 2, failFast: false });
  expect(exitCode).toBe(3);
  expect(results.find((r) => r.name === "compile")?.exitCode).toBe(3);
  expect(results.find((r) => r.name === "lint")?.exitCode).toBe(0);
  expect(results.find((r) => r.name === "test")).toBeUndefined();
});

test("fail-fast terminates grandchild processes holding stdout/stderr open", async () => {
  const steps: CheckStep[] = [
    { name: "boom", cmd: bunEval("await Bun.sleep(100); console.error('boom'); process.exit(7)") },
    { name: "nested", cmd: ["sh", "-c", "sleep 5 & wait"] },
  ];
  const started = performance.now();
  const { exitCode, results } = await runChecks(steps, { concurrency: 2, failFast: true });
  const elapsed = performance.now() - started;
  expect(exitCode).toBe(7);
  expect(results.find((r) => r.name === "boom")?.exitCode).toBe(7);
  expect(elapsed).toBeLessThan(2000);
});

test("SIGINT stops queued steps and preserves exit code 130 in keep-going mode", async () => {
  const script = `
    import { runChecks } from "./tools/check.ts";
    const steps = [
      { name: "active", cmd: ["sh", "-c", "sleep 5 & wait"] },
      { name: "queued", cmd: [process.execPath, "-e", "console.log('QUEUED_RAN')"] },
    ];
    const { exitCode } = await runChecks(steps, { concurrency: 1, failFast: false });
    process.exit(exitCode);
  `;
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  await Bun.sleep(200);
  proc.kill("SIGINT");
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(exitCode).toBe(130);
  expect(stdout).not.toContain("QUEUED_RAN");
  expect(stdout).toContain("Interrupted by SIGINT");
});
