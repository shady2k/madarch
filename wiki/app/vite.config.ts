import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const likec4DataId = '\0madarch:likec4-data';

function splitLikeC4Data(): Plugin {
  let data: string | undefined;
  return {
    name: 'madarch:split-likec4-data',
    apply: 'build',
    resolveId(id) {
      if (id === likec4DataId) return id;
    },
    load(id) {
      if (id === likec4DataId) return data;
    },
    transform(code, id) {
      if (!id.endsWith('/node_modules/likec4/react/index.mjs')) return;
      // LikeC4 ships the renderer and its inline styles in one prebuilt module.
      // Move large immutable strings to a side chunk, keeping shadow-root injection intact.
      const literals = this.parse(code).body.flatMap(statement => statement.type === 'VariableDeclaration'
        ? statement.declarations.flatMap(({ init }) => init?.type === 'Literal'
          && typeof init.value === 'string' && init.value.length >= 8_000 ? [init] : [])
        : []);
      if (literals.length === 0) return;
      const names = literals.map((_, at) => `__madarchLikeC4Data${at}`);
      data = literals.map(({ start, end }, at) => `export const ${names[at]} = ${code.slice(start, end)};`).join('\n');
      let transformed = `import { ${names.join(', ')} } from ${JSON.stringify(likec4DataId)};\n`;
      let start = 0;
      for (const [at, literal] of literals.entries()) {
        transformed += code.slice(start, literal.start) + names[at];
        start = literal.end;
      }
      return { code: transformed + code.slice(start), map: null };
    },
  };
}

// The wiki app is built to static files in dist/; the madarch server serves them
// (decision 0018). Tailwind v4 runs through @tailwindcss/vite; the theme reads
// the design tokens by name, so the token sheet (styles/tokens.css) stays the
// single source of the values.
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // LikeC4's React runtime imports `createRequire` from `node:module` as it initialises; a browser has no such
      // module, and the import alone breaks the picture's first paint. The shim stands, and a call names why.
      'node:module': fileURLToPath(new URL('./src/shims/node-module.ts', import.meta.url)),
    },
  },
  plugins: [react(), tailwindcss(), splitLikeC4Data()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    manifest: 'wiki-assets.json',
    // A preload Vite injects for a dynamic import is named from the server root (`/assets/elk.bundled-….js`), while the
    // import it preloads resolves beside the module — a product's wiki is served under `/products/<folder>/`, so the same
    // 1.4 MB ELK chunk came down twice (madarch-47vw.20). The product's address is known only to the page, at run time,
    // so a dynamic chunk stands with the import that asks it: the HTML entry keeps the preload its own address fixes.
    modulePreload: { resolveDependencies: (_filename, deps, context) => context.hostType === 'html' ? deps : [] },
    rolldownOptions: {
      input: {
        wiki: fileURLToPath(new URL('./index.html', import.meta.url)),
        login: fileURLToPath(new URL('./login.html', import.meta.url)),
      },
      output: { codeSplitting: { groups: [{ name: 'likec4-data', test: id => id === likec4DataId }] } },
    },
  },
});
