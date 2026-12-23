import { useEffect, useState } from "react";

const KEY = "madarch.sidebar.pins";

function readPins(): ReadonlySet<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(value)) return new Set(value.filter((item): item is string => typeof item === "string"));
  } catch {
    // Browser storage can be unavailable or contain stale data.
  }
  return new Set();
}

export function usePins(): ReadonlySet<string> {
  const [pins, save] = useState(readPins);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) save(readPins());
    };
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("storage", sync);
    };
  }, []);
  return pins;
}

export function togglePin(operation: string) {
  const pins = new Set(readPins());
  if (!pins.delete(operation)) pins.add(operation);
  try {
    localStorage.setItem(KEY, JSON.stringify([...pins]));
    // The native event reaches other tabs; dispatch it here for both active layouts.
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
  } catch {
    // Restricted storage must not break catalogue navigation.
  }
}
