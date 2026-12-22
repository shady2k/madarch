import { version, type LayoutNode, type ObjectLayout } from "./object.ts";
import { array, key, oneOf, record, schema, shape } from "./shape.ts";
const leaf = {
  region: { region: oneOf("title", "properties", "body", "relations") },
  field: { field: key, format: key },
  extension: { extensionId: key },
};
const common = { instanceId: key };
function nodeShape(raw: Record<string, unknown>, child: (raw: unknown) => raw is LayoutNode): boolean {
  if (raw.kind === "group")
    return (
      shape(raw, {
        ...common,
        kind: oneOf("group"),
        axis: oneOf("row", "column"),
        children: array(child),
      }) && (raw.children as unknown[]).length > 0
    );
  if (!oneOf("region", "field", "extension")(raw.kind)) return false;
  return shape(raw, { ...common, kind: oneOf(raw.kind), ...leaf[raw.kind] });
}
export const objectLayoutSchema = schema((raw): raw is ObjectLayout => {
  let nodes = 0;
  const visit = (value: unknown, depth: number): value is LayoutNode =>
    ++nodes <= 128 &&
    depth <= 16 &&
    record(value) &&
    nodeShape(value, (child): child is LayoutNode => visit(child, depth + 1));
  return shape(raw, { version, root: (root) => visit(root, 1) });
});
