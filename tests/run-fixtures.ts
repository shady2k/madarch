import { runG1ToG4Fixtures } from "./g1-g4.fixtures.ts";
import { runG5AndG6Fixtures } from "./g5-g6.fixtures.ts";

const total = runG1ToG4Fixtures() + runG5AndG6Fixtures();
console.log(`All ${String(total)} paired G1-G6 fixtures passed`);
