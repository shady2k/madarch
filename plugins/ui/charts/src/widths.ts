const WIDTH_PERCENT_CLASSES = [
  "w-[0%]",
  "w-[1%]",
  "w-[2%]",
  "w-[3%]",
  "w-[4%]",
  "w-[5%]",
  "w-[6%]",
  "w-[7%]",
  "w-[8%]",
  "w-[9%]",
  "w-[10%]",
  "w-[11%]",
  "w-[12%]",
  "w-[13%]",
  "w-[14%]",
  "w-[15%]",
  "w-[16%]",
  "w-[17%]",
  "w-[18%]",
  "w-[19%]",
  "w-[20%]",
  "w-[21%]",
  "w-[22%]",
  "w-[23%]",
  "w-[24%]",
  "w-[25%]",
  "w-[26%]",
  "w-[27%]",
  "w-[28%]",
  "w-[29%]",
  "w-[30%]",
  "w-[31%]",
  "w-[32%]",
  "w-[33%]",
  "w-[34%]",
  "w-[35%]",
  "w-[36%]",
  "w-[37%]",
  "w-[38%]",
  "w-[39%]",
  "w-[40%]",
  "w-[41%]",
  "w-[42%]",
  "w-[43%]",
  "w-[44%]",
  "w-[45%]",
  "w-[46%]",
  "w-[47%]",
  "w-[48%]",
  "w-[49%]",
  "w-[50%]",
  "w-[51%]",
  "w-[52%]",
  "w-[53%]",
  "w-[54%]",
  "w-[55%]",
  "w-[56%]",
  "w-[57%]",
  "w-[58%]",
  "w-[59%]",
  "w-[60%]",
  "w-[61%]",
  "w-[62%]",
  "w-[63%]",
  "w-[64%]",
  "w-[65%]",
  "w-[66%]",
  "w-[67%]",
  "w-[68%]",
  "w-[69%]",
  "w-[70%]",
  "w-[71%]",
  "w-[72%]",
  "w-[73%]",
  "w-[74%]",
  "w-[75%]",
  "w-[76%]",
  "w-[77%]",
  "w-[78%]",
  "w-[79%]",
  "w-[80%]",
  "w-[81%]",
  "w-[82%]",
  "w-[83%]",
  "w-[84%]",
  "w-[85%]",
  "w-[86%]",
  "w-[87%]",
  "w-[88%]",
  "w-[89%]",
  "w-[90%]",
  "w-[91%]",
  "w-[92%]",
  "w-[93%]",
  "w-[94%]",
  "w-[95%]",
  "w-[96%]",
  "w-[97%]",
  "w-[98%]",
  "w-[99%]",
  "w-[100%]",
] as const;

export function widthClassForPercent(percent: number): string {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return WIDTH_PERCENT_CLASSES[clamped] ?? "w-[0%]";
}

export function widthClass(value: number, total: number): string {
  if (total <= 0 || value <= 0) return "w-[0%]";
  return widthClassForPercent(Math.max(1, Math.round((value / total) * 100)));
}

function largestIndex(values: readonly number[], minValue: number): number {
  let best = -1;
  for (let i = 0; i < values.length; i += 1) {
    const cur = values[i] ?? 0;
    if (cur > minValue && (best === -1 || cur > (values[best] ?? 0))) best = i;
  }
  return best;
}

export function allocateStackedPercents(values: readonly number[]): readonly number[] {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => 0);
  const percents = values.map((v) => (v > 0 ? Math.max(1, Math.round((v / total) * 100)) : 0));
  let diff = percents.reduce((sum, p) => sum + p, 0) - 100;
  while (diff !== 0) {
    const idx = largestIndex(percents, diff > 0 ? 1 : 0);
    if (idx === -1) break;
    percents[idx] = (percents[idx] ?? 0) - Math.sign(diff);
    diff -= Math.sign(diff);
  }
  return percents;
}
