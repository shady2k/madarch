export function failedFill(output: unknown): boolean {
  if (typeof output !== "object" || output === null || !("value" in output)) return false;
  const report = output.value;
  return typeof report === "object" && report !== null && "status" in report && report.status === "failed";
}
