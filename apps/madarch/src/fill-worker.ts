if (process.env.MADARCH_FILL_SANDBOX_ACTIVE !== "1") throw new Error("Missing fill worker seccomp guard");
const { runWorker } = await import("./fill-worker-handler.ts");
await runWorker();

export {};
