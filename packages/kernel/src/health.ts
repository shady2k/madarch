export function health(live: boolean, started: boolean, count: number): { live: boolean; ready: boolean } {
  return { live, ready: live && started && count > 0 };
}
