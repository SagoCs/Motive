import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const prod = process.argv.includes('--prod');
const iconOut = join('dist', 'icon.ico');
const iconSrc = join('design', 'logos', 'spark-orbit.svg');
const iconForge = join('scripts', 'icon-forge.cjs');

let iconUpToDate = false;
if (existsSync(iconOut) && existsSync(iconSrc) && existsSync(iconForge)) {
  const outMtime = statSync(iconOut).mtimeMs;
  iconUpToDate = outMtime >= statSync(iconSrc).mtimeMs && outMtime >= statSync(iconForge).mtimeMs;
}

if (existsSync('dist')) {
  for (const name of readdirSync('dist')) {
    if (iconUpToDate && name === 'icon.ico') continue;
    rmSync(join('dist', name), { recursive: true, force: true });
  }
} else {
  mkdirSync('dist', { recursive: true });
}

const common = {
  bundle: true,
  minify: prod,
  sourcemap: !prod,
  logLevel: 'info',
};

await Promise.all([
  esbuild.build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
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
    loader: { '.woff2': 'file', '.svg': 'file', '.png': 'file' },
    assetNames: 'assets/[name]-[hash]',
  }),
]);

cpSync('src/renderer/index.html', 'dist/index.html');

if (!iconUpToDate) {
  const r = spawnSync(join('node_modules', 'electron', 'dist', 'electron.exe'), [iconForge], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: 'inherit',
  });
  if (r.status !== 0) console.log('icon forge skipped (non-fatal)');
}

console.log(prod ? 'build complete (prod)' : 'build complete');
