import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultSteps, runChecks, type CheckStep } from "../tools/check.ts";

function bunEval(code: string): string[] {
  return [process.execPath, "-e", code];
}

test("defaultSteps runs types once, both knip checks in parallel, and gates test on compile", () => {
  const steps = defaultSteps("bun");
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
  expect(steps.find((s) => s.name === "unused-all")?.cmd).toEqual(["bun", "run", "unused:all"]);
  expect(steps.find((s) => s.name === "unused-prod")?.cmd).toEqual(["bun", "run", "unused:prod"]);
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

async function withDetachedStdioFixture(
  run: (active: CheckStep, ready: string, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "madarch-check-"));
  try {
    const ready = path.join(dir, "ready");
    const survived = path.join(dir, "survived");
    const worker = `
      process.on("SIGTERM", () => {});
      await Bun.write(${JSON.stringify(ready)}, "ready");
      await Bun.sleep(2200);
      await Bun.write(${JSON.stringify(survived)}, "escaped cancellation");
    `;
    const active = {
      name: "active",
      cmd: bunEval(`
        const worker = Bun.spawn(${JSON.stringify(bunEval(worker))}, { stdout: "ignore", stderr: "ignore" });
        await worker.exited;
      `),
    };
    await run(active, ready, dir);
    // A runner that returns as soon as the leader exits leaves enough time for the marker.
    await Bun.sleep(2300);
    expect(await Bun.file(survived).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function waitForMarker(ready: string): string {
  return `
    const deadline = Date.now() + 2000;
    while (!(await Bun.file(${JSON.stringify(ready)}).exists())) {
      if (Date.now() >= deadline) process.exit(99);
      await Bun.sleep(10);
    }
  `;
}

test.skipIf(process.platform === "win32")(
  "fail-fast waits for escalation after the group leader exits",
  async () => {
    await withDetachedStdioFixture(async (active, ready) => {
      const { exitCode } = await runChecks(
        [active, { name: "fail", cmd: bunEval(`${waitForMarker(ready)}; process.exit(7)`) }],
        { concurrency: 2 },
      );
      expect(exitCode).toBe(7);
    });
  },
  8000,
);

test.skipIf(process.platform === "win32")(
  "spawn failure cancels active process groups before rejecting",
  async () => {
    await withDetachedStdioFixture(async (active, ready, dir) => {
      await runChecks(
        [
          active,
          { name: "ready", cmd: bunEval(waitForMarker(ready)) },
          { name: "missing", cmd: [path.join(dir, "missing-executable")], after: ["ready"] },
        ],
        { concurrency: 2 },
      ).then(
        () => {
          throw new Error("Expected spawn to reject");
        },
        (error: unknown) => {
          expect(String(error)).toContain("missing-executable");
        },
      );
    });
  },
  8000,
);
