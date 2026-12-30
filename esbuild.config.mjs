import esbuild from 'esbuild';
import process from 'process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import builtinModules from 'builtin-modules';

const root = path.dirname(fileURLToPath(import.meta.url));
const prod = process.argv[2] === 'production';

/**
 * 把 Python 内核（koodo_bridge.py + koodo2ob.py）当成文本打进 main.js。
 * Obsidian 社区市场只分发 main.js / manifest.json / styles.css，带不了 .py，
 * 所以运行时由 src/python.ts 按内容 hash 释放到插件目录 scripts/<hash>/ 再调用。
 */
const pyEmbedPlugin = {
  name: 'py-embed',
  setup(build) {
    build.onResolve({ filter: /^virtual:(python|template):/ }, (args) => {
      if (args.path.startsWith('virtual:template:')) {
        const name = args.path.slice('virtual:template:'.length);
        return { path: path.join(root, 'templates', name), namespace: 'py-embed' };
      }
      const name = args.path.slice('virtual:python:'.length);
      const inRepo = path.join(root, 'python', name);
      return {
        path: fs.existsSync(inRepo) ? inRepo : path.resolve(root, '..', name),
        namespace: 'py-embed',
      };
    });
    build.onLoad({ filter: /.*/, namespace: 'py-embed' }, (args) => {
      const src = fs.readFileSync(args.path, 'utf8');
      return {
        contents: `export default ${JSON.stringify(src)};`,
        loader: 'js',
        watchFiles: [args.path],
      };
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const options = {
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian',
    'electron',
    '@codemirror/*',
    '@lezer/*',
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
  ],
  plugins: [pyEmbedPlugin],
  format: 'cjs',
  target: 'es2018',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  minify: prod,
  outfile: 'main.js',
};

if (prod) {
  await esbuild.build(options);
} else {
  const ctx = await esbuild.context(options);
  await ctx.watch();
}
