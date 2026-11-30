import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const tag = process.argv[2] ?? '';
if (!/^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(tag)) {
  console.error('Pass a release tag in the form vMAJOR.MINOR.PATCH.');
  process.exit(1);
}

const version = tag.slice(1);
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const npmLock = readJson('package-lock.json');
const cargo = JSON.parse(execFileSync('cargo', [
  'metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--format-version', '1',
  '--no-deps', '--locked',
], { encoding: 'utf8' }));

const versions = {
  'package.json': readJson('package.json').version,
  'package-lock.json': npmLock.version,
  'package-lock.json root package': npmLock.packages?.['']?.version,
  'src-tauri/tauri.conf.json': readJson('src-tauri/tauri.conf.json').version,
  'src-tauri/Cargo.toml': cargo.packages.find((pkg) => pkg.name === 'nolora')?.version,
};
const mismatches = Object.entries(versions).filter(([, actual]) => actual !== version);
if (mismatches.length) {
  for (const [path, actual] of mismatches) {
    console.error(`${path} has version ${actual ?? '(missing)'}. Expected ${version}.`);
  }
  process.exit(1);
}

console.log(`Project versions match ${tag}.`);
