export function linkAbort(parent: AbortSignal) {
  const controller = new AbortController();
  const onAbort = () => {
    controller.abort(parent.reason);
  };
  if (parent.aborted) controller.abort(parent.reason);
  else parent.addEventListener("abort", onAbort, { once: true });
  const cleanup = () => {
    parent.removeEventListener("abort", onAbort);
    controller.abort();
  };
  return { controller, cleanup };
}
