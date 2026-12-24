import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

function prepareWindowsEsbuild() {
  if (process.platform !== 'win32') return;
  const architecture = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'ia32' : 'x64';
  const source = path.join(process.cwd(), 'node_modules', '@esbuild', `win32-${architecture}`, 'esbuild.exe');
  if (!existsSync(source)) return;

  // Sandboxed Windows installations may mark the package binary as low integrity.
  // A normal-integrity copy can create and remove transform files in the user temp directory.
  const directory = path.join(tmpdir(), 'embedlens-tools');
  const target = path.join(directory, 'esbuild.exe');
  mkdirSync(directory, { recursive: true });
  if (!existsSync(target) || statSync(source).mtimeMs > statSync(target).mtimeMs) {
    copyFileSync(source, target);
  }
  process.env.ESBUILD_BINARY_PATH = target;
}

function precompressAssets() {
  const root = path.join(process.cwd(), 'dist');
  const files = [path.join(root, 'index.html')];
  const assets = path.join(root, 'assets');
  for (const name of readdirSync(assets)) {
    if (name.endsWith('.js') || name.endsWith('.css')) files.push(path.join(assets, name));
  }
  for (const file of files) {
    writeFileSync(`${file}.gz`, gzipSync(readFileSync(file), { level: 9 }));
  }
}

prepareWindowsEsbuild();
const { build } = await import('vite');
await build();
precompressAssets();
