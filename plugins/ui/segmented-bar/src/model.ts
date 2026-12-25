import { localization } from "@madarch/contract-i18n";
import type { UiSegmentedBarPalette } from "@madarch/contract-ui";

const PALETTE_CLASSES: Readonly<Record<UiSegmentedBarPalette, string>> = {
  1: "bg-[var(--chart-cat-1)]",
  2: "bg-[var(--chart-cat-2)]",
  3: "bg-[var(--chart-cat-3)]",
  4: "bg-[var(--chart-cat-4)]",
  5: "bg-[var(--chart-cat-5)]",
  6: "bg-[var(--chart-cat-6)]",
  7: "bg-[var(--chart-cat-7)]",
};

export function language(): string {
  return localization()?.language() ?? "en";
}

export function paletteClass(index: UiSegmentedBarPalette): string {
  return PALETTE_CLASSES[index];
}

export function formatShare(value: number, sum: number, locale: string): string {
  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (!(sum > 0) || !(value > 0)) return `${percent.format(0)}%`;
  const share = (value / sum) * 100;
  return share < 0.1 ? `< ${percent.format(0.1)}%` : `${percent.format(Math.min(100, share))}%`;
}

export function shareWeight(value: number, sum: number): number {
  if (sum <= 0 || value <= 0) return 0;
  return Math.max(1, Math.round((value / sum) * 100));
}
