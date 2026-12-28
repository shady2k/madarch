export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  references?: { schema: string | null; table: string; column: string | null };
  default?: string;
  constraints: string[];
}
export interface Index {
  name: string;
  columns: string[];
  unique: boolean;
}
export interface ParsedTable {
  name: string;
  schema: string | null;
  dbms: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  constraints: string[];
  columns: Column[];
  indexes: Index[];
}

export function makeColumn(name: string, type: string): Column {
  return { name, type, nullable: true, primaryKey: false, constraints: [] };
}
