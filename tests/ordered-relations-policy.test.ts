import { expect, test } from "bun:test";
import { runG1G2 } from "../gates/g1-g2.ts";
import { runG6 } from "../gates/g6.ts";
import { copyBase, withTempDir } from "./harness.ts";

const dir = "plugins/data/graph";
const dependency = "fractional-indexing";
const manifest = { name: "@madarch/plugin-graph", exports: { ".": "./src/index.ts" } };
const entry = "export const createGraph = () => undefined;";
const source = 'import { generateKeyBetween } from "fractional-indexing"; void generateKeyBetween;';

test("G1 and G6 admit only the exact package version and only its placement module", () => {
  for (const [version, file, allowed] of [
    ["4.0.0", `${dir}/src/placement.ts`, true],
    ["^4.0.0", `${dir}/src/placement.ts`, false],
    ["4.0.0", `${dir}/src/other.ts`, false],
    ["4.0.0", "plugins/data/graph-operations/src/placement.ts", false],
  ] as const) {
    const files = {
      [`${dir}/package.json`]: JSON.stringify({ ...manifest, dependencies: { [dependency]: version } }),
      [`${dir}/src/index.ts`]: entry,
      [file]: source,
    };
    withTempDir(copyBase(files), (root) => {
      const blocked = [...runG1G2(root), ...runG6(root)].some((v) => v.message.includes(dependency));
      expect(blocked).toBe(!allowed);
    });
  }
});
