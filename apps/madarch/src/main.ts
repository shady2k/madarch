import { createKernel } from "@madarch/kernel";

const kernel = createKernel();
await kernel.start();
console.log(kernel.health());
await kernel.stop();
