import fs from 'node:fs';
import path from 'node:path';

/**
 * Code practice runtimes, served from this site (no CDN): SQLite (sql.js) and Python (Pyodide),
 * both WebAssembly. They stay in node_modules: the dev server serves them from there and the
 * build copies them to dist/sandbox/, next to the workers in public/sandbox/.
 */
const FILES = {
  'sandbox/sqljs/sql-wasm.js': 'node_modules/sql.js/dist/sql-wasm.js',
  'sandbox/sqljs/sql-wasm.wasm': 'node_modules/sql.js/dist/sql-wasm.wasm',
  'sandbox/pyodide/pyodide.mjs': 'node_modules/pyodide/pyodide.mjs',
  'sandbox/pyodide/pyodide.asm.mjs': 'node_modules/pyodide/pyodide.asm.mjs',
  'sandbox/pyodide/pyodide.asm.wasm': 'node_modules/pyodide/pyodide.asm.wasm',
  'sandbox/pyodide/python_stdlib.zip': 'node_modules/pyodide/python_stdlib.zip',
  'sandbox/pyodide/pyodide-lock.json': 'node_modules/pyodide/pyodide-lock.json',
};

const TYPES = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.json': 'application/json',
};

export function sandboxAssets() {
  let root = process.cwd();
  let outDir = 'dist';
  const serve = (server) => {
    server.middlewares.use((req, res, next) => {
      const name = decodeURIComponent((req.url || '').split('?')[0]).replace(/^\//, '');
      const source = FILES[name];
      if (!source) return next();
      res.setHeader('Content-Type', TYPES[path.extname(name)] || 'application/octet-stream');
      fs.createReadStream(path.join(root, source)).on('error', next).pipe(res);
      return undefined;
    });
  };
  return {
    name: 'focusflow-sandbox-assets',
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer: serve,
    writeBundle() {
      for (const [target, source] of Object.entries(FILES)) {
        const destination = path.join(outDir, target);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(root, source), destination);
      }
    },
  };
}
