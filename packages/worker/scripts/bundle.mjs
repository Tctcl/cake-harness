import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workerRoot = resolve(__dirname, '..');
const pkgJsonPath = join(workerRoot, 'package.json');

async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    // Fall back to resolving esbuild from workspace tools (tsx / vite)
  }

  const workerReq = createRequire(pkgJsonPath);
  for (const hostPkg of ['tsx/package.json', 'vite/package.json']) {
    try {
      const hostPkgPath = workerReq.resolve(hostPkg);
      const hostReq = createRequire(hostPkgPath);
      const esbuildEntry = hostReq.resolve('esbuild');
      return await import(pathToFileURL(esbuildEntry).href);
    } catch {
      // Try next host package
    }
  }

  throw new Error('Could not resolve esbuild from @cake/worker or workspace dependencies');
}

const esbuild = await loadEsbuild();

await esbuild.build({
  entryPoints: [join(workerRoot, 'dist', 'cli.js')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: join(workerRoot, 'dist', 'cake-worker-bundle.mjs'),
  external: ['node:*'],
  banner: {
    js: [
      'import { createRequire as __cakeCreateRequire } from "node:module";',
      'const require = __cakeCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  logLevel: 'info',
});
