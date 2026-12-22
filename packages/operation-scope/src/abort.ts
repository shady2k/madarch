export async function awaitWithSignal(v: unknown, sig: AbortSignal): Promise<unknown> {
  if (typeof (v as PromiseLike<unknown> | null)?.then !== "function") return v;
  const pending = Promise.resolve(v);
  const aborted = new Error("Aborted");
  if (sig.aborted) return Promise.race([Promise.reject(aborted), pending]);
  const { promise: ab, reject } = Promise.withResolvers<never>();
  const onAbort = () => {
    reject(aborted);
  };
  sig.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([pending, ab]);
  } finally {
    sig.removeEventListener("abort", onAbort);
  }
}
