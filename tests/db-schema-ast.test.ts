import { expect, test } from "bun:test";
import { parseSchemaFile } from "../plugins/fill/db-schema/src/parse.ts";
import { erDiagram } from "../plugins/fill/db-schema/src/diagram.ts";

const parse = (source: string) => parseSchemaFile("migration.sql", source, true);

test("PostgreSQL DDL combines ALTER TABLE and CREATE INDEX with typed columns", () => {
  const tables = parse(`CREATE TABLE app.parent (id uuid PRIMARY KEY);
CREATE TABLE app.child (id uuid, parent uuid NOT NULL, caption varchar(42) DEFAULT 'child');
ALTER TABLE app.child ADD FOREIGN KEY (parent) REFERENCES app.parent;
CREATE UNIQUE INDEX child_idx ON app.child(parent);`);
  const child = tables.find((table) => table.name === "child");
  expect(child?.columns[1]).toMatchObject({
    nullable: false,
    references: { schema: "app", table: "parent", column: null },
  });
  expect(child?.columns[2]).toMatchObject({ type: "varchar(42)", default: "'child'" });
  expect(child?.indexes).toEqual([{ name: "child_idx", columns: ["parent"], unique: true }]);
  expect(erDiagram(tables, child)).toContain("}o..||");
  expect(erDiagram([...tables].reverse())).toBe(erDiagram(tables));
});

test("SQLite and MySQL DDL keep dialect-specific definitions", () => {
  const [sqlite] = parse(
    "CREATE TABLE item (id INTEGER PRIMARY KEY AUTOINCREMENT, parent INTEGER REFERENCES item(id));",
  );
  expect(sqlite).toMatchObject({
    dbms: "sqlite",
    columns: [
      { name: "id", primaryKey: true },
      { name: "parent", references: { table: "item", column: "id" } },
    ],
  });
  const [mysql] = parse(
    "CREATE TABLE item (id INT AUTO_INCREMENT PRIMARY KEY, caption VARCHAR(60), INDEX caption_idx (caption));",
  );
  expect(mysql).toMatchObject({ dbms: "mysql", indexes: [{ name: "caption_idx", columns: ["caption"] }] });
});

test("Drizzle AST follows table bindings, column aliases and indexes", () => {
  const tables = parseSchemaFile(
    "schema.ts",
    `
// pgTable("not_a_table", {});
const node = sqliteTable("node", { id: integer("node_id").primaryKey() });
const child = sqliteTable("child", { ref: integer("parent_id").notNull().references(() => node.id) }, (t) => [index("child_idx").on(t.ref)]);
`,
    false,
  );
  expect(tables.map((t) => t.name)).toEqual(["node", "child"]);
  expect(tables[1]?.columns[0]).toMatchObject({ name: "parent_id", references: { table: "node", column: "node_id" } });
  expect(tables[1]?.indexes[0]).toMatchObject({ name: "child_idx", columns: ["parent_id"] });
});

test("madarch OAuth DDL includes columns, implicit FK targets and expiry index", async () => {
  const file = "plugins/storage/auth/src/oauth-statements.ts";
  const tables = parseSchemaFile(file, await Bun.file(new URL(`../${file}`, import.meta.url)).text(), false);
  const codes = tables.find((t) => t.name === "auth_oauth_codes");
  expect(codes?.columns).toHaveLength(11);
  expect(codes?.columns[0]).toMatchObject({ name: "secret_hash", primaryKey: true, nullable: false });
  expect(codes?.columns[1]?.references).toEqual({ schema: null, table: "auth_oauth_clients", column: null });
  expect(codes?.indexes[0]?.columns).toEqual(["expires_at"]);
});
