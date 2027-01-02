function hasThen(value: object): boolean {
  return "then" in value && typeof value.then === "function";
}

export async function awaitWithSignal<T>(v: T, sig: AbortSignal): Promise<Awaited<T>> {
  if (v === null || (typeof v !== "object" && typeof v !== "function") || !hasThen(v)) return await v;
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
