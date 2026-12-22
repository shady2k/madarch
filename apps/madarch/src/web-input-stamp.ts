// The application host supplies only metadata for the published UI bundle's inputs.
export async function uiInputStamp(file: string): Promise<string | undefined> {
  const stat = await Bun.file(file)
    .stat()
    .catch(() => undefined);
  return stat && [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}
