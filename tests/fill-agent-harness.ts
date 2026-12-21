import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { makeMdFixture, makeK, type MockRunFn } from "./fill-agent-fixture.ts";
export async function withMdFixture(runFn: MockRunFn, run: (ops: Operations, dir: string) => Promise<void>) {
  const [fx, k] = [makeMdFixture(), makeK(runFn)];
  await k.start();
  try {
    await k.use(operations, (ops) => run(ops, fx.dir));
  } finally {
    await k.stop();
    fx.cleanup();
  }
}
