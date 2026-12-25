import type { UiInspection } from "@madarch/contract-ui";

function Outline({ rect }: { rect: UiInspection["rect"] }) {
  return (
    <rect
      aria-hidden="true"
      data-testid="component-inspector-outline"
      x={rect.left}
      y={rect.top}
      width={rect.width}
      height={rect.height}
      fill="none"
      stroke="currentColor"
      strokeDasharray="5 4"
    />
  );
}

export function renderOutlines(items: readonly UiInspection[]) {
  return (
    <svg aria-hidden="true" className="pointer-events-none fixed inset-0 z-[69] size-full text-ink">
      {items.map(({ path, rect }) => (
        <Outline key={path} rect={rect} />
      ))}
    </svg>
  );
}
