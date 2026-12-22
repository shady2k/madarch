import { installColorTheme, type ColorTheme, type UiColorTheme } from "@madarch/contract-ui";

const THEME_KEY = "madarch.color-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

const isTheme = (value: unknown): value is UiColorTheme => value === "light" || value === "dark";

function readDocumentTheme(): UiColorTheme | undefined {
  if (typeof document === "undefined") return undefined;
  const pinned = document.documentElement.dataset.theme;
  return isTheme(pinned) ? pinned : undefined;
}

function readSavedTheme(): UiColorTheme | undefined {
  if (typeof localStorage === "undefined") return undefined;
  const saved = localStorage.getItem(THEME_KEY);
  return isTheme(saved) ? saved : undefined;
}

function readSystemTheme(): UiColorTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function writeDocumentTheme(next: UiColorTheme): void {
  if (typeof document !== "undefined") document.documentElement.dataset.theme = next;
}

function onStorage(event: StorageEvent): void {
  if (event.key !== THEME_KEY) return;
  if (isTheme(event.newValue)) writeDocumentTheme(event.newValue);
  notify();
}

function read(): UiColorTheme {
  return readDocumentTheme() ?? readSavedTheme() ?? readSystemTheme();
}

function set(next: UiColorTheme): void {
  writeDocumentTheme(next);
  if (typeof localStorage !== "undefined") localStorage.setItem(THEME_KEY, next);
  notify();
}

function toggle(): UiColorTheme {
  const next: UiColorTheme = read() === "dark" ? "light" : "dark";
  set(next);
  return next;
}

function sync(): void {
  const saved = readSavedTheme();
  if (!saved || readDocumentTheme() === saved) return;
  writeDocumentTheme(saved);
  notify();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

const browserColorTheme: ColorTheme = Object.freeze({ read, set, toggle, sync, subscribe });
installColorTheme(browserColorTheme);
