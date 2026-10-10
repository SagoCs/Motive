import * as esbuild from 'esbuild';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';

rmSync('dist', { recursive: true, force: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info' };

await Promise.all([
  esbuild.build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron', 'koffi'],
    outfile: 'dist/main.js',
  }),
  esbuild.build({
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    sourcemap: false,
    outfile: 'dist/preload.js',
  }),
  esbuild.build({
    ...common,
    entryPoints: ['src/renderer/index.ts'],
    platform: 'browser',
    target: 'chrome126',
    format: 'iife',
    outfile: 'dist/renderer.js',
    loader: { '.woff': 'file', '.woff2': 'file', '.svg': 'file', '.png': 'file' },
    assetNames: 'assets/[name]-[hash]',
  }),
]);

cpSync('src/renderer/index.html', 'dist/index.html');

import('node:child_process').then(({ spawnSync }) => {
  const r = spawnSync(join('node_modules', 'electron', 'dist', 'electron.exe'), [join('scripts', 'icon-forge.cjs')], { cwd: process.cwd(), windowsHide: true, stdio: 'inherit' });
  if (r.status !== 0) console.log('icon forge skipped (non-fatal)');
  console.log('build complete');
});
