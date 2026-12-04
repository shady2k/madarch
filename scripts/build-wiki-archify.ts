/** Carry the unmodified upstream Archify CLI modules and their package assets in the wiki build. */
import { cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'vendor', 'archify');
const destination = join(root, 'wiki', 'app', 'dist', 'archify', 'vendor', 'archify');
cpSync(source, destination, { recursive: true });
