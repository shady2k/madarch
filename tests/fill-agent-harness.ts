import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { makeMdFixture, makeK, type MockTurnFn } from "./fill-agent-fixture.ts";
export async function withMdFixture(turnFn: MockTurnFn, run: (ops: Operations, dir: string) => Promise<void>) {
  const [fx, k] = [makeMdFixture(), makeK(turnFn)];
  await k.start();
  try {
    await k.use(operations, (ops) => run(ops, fx.dir));
  } finally {
    await k.stop();
    fx.cleanup();
  }
}
