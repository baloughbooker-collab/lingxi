import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function buildElectron() {
  const common = {
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    sourcemap: true,
    external: ['electron', 'sherpa-onnx-node'],
  };

  await esbuild.build({
    ...common,
    entryPoints: [path.join(rootDir, 'electron/main/index.ts')],
    outfile: path.join(rootDir, 'dist/main/index.cjs'),
  });

  await esbuild.build({
    ...common,
    entryPoints: [path.join(rootDir, 'electron/preload/index.ts')],
    outfile: path.join(rootDir, 'dist/preload/index.cjs'),
  });

  console.log('[build-electron] Built dist/main/index.cjs and dist/preload/index.cjs');
}

buildElectron().catch((err) => {
  console.error('[build-electron] Failed:', err);
  process.exit(1);
});
