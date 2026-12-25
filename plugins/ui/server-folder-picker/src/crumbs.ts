import type { UiBreadcrumbItem, UiServerFolderPickerListing } from "@madarch/contract-ui";

function within(root: string, path: string): boolean {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path === root || path.startsWith(prefix);
}

function crumbFor(
  label: string,
  target: string,
  fullPath: string,
  onPath: (path: string | undefined) => void,
): UiBreadcrumbItem {
  if (target === fullPath) return { label };
  return {
    label,
    onSelect: () => {
      onPath(target);
    },
  };
}

function segmentCrumbs(
  base: string,
  rest: string,
  fullPath: string,
  onPath: (path: string | undefined) => void,
): UiBreadcrumbItem[] {
  const items: UiBreadcrumbItem[] = [];
  let current = base;
  for (const segment of rest.split("/").filter(Boolean)) {
    const target = current === "/" ? `/${segment}` : `${current}/${segment}`;
    current = target;
    items.push(crumbFor(segment, target, fullPath, onPath));
  }
  return items;
}

function absoluteCrumbs(path: string, onPath: (path: string | undefined) => void): UiBreadcrumbItem[] {
  const root = crumbFor("/", "/", path, onPath);
  if (path === "/") return [root];
  return [root, ...segmentCrumbs("/", path.slice(1), path, onPath)];
}

function rootCrumbs(
  root: string,
  path: string,
  rootsLabel: string,
  onPath: (path: string | undefined) => void,
): UiBreadcrumbItem[] {
  const base: UiBreadcrumbItem = {
    label: rootsLabel,
    onSelect: () => {
      onPath(undefined);
    },
  };
  const segments = segmentCrumbs(root, path.slice(root.length), path, onPath);
  if (root === "/") return [base, ...segments];
  const rootName = root.split("/").filter(Boolean).pop() ?? "/";
  return [base, crumbFor(rootName, root, path, onPath), ...segments];
}

export function folderCrumbs(
  listing: UiServerFolderPickerListing,
  rootsLabel: string,
  onPath: (path: string | undefined) => void,
): UiBreadcrumbItem[] {
  const path = listing.path;
  if (!path) return [{ label: rootsLabel }];
  const root = (listing.roots ?? []).find((candidate) => within(candidate, path));
  if (root) return rootCrumbs(root, path, rootsLabel, onPath);
  return absoluteCrumbs(path, onPath);
}
