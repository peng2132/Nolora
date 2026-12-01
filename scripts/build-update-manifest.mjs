import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [directory, tag, repository] = process.argv.slice(2);
if (!directory || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag ?? '') ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) {
  throw new Error('Usage: node scripts/build-update-manifest.mjs DIRECTORY vMAJOR.MINOR.PATCH OWNER/REPO');
}

const version = tag.slice(1);
const release = `https://github.com/${repository}/releases/download/${tag}`;
const notes = readFileSync(new URL(`../docs/releases/${tag}.md`, import.meta.url), 'utf8').trim();
if (!notes) throw new Error(`Release notes for ${tag} are empty.`);
const publicKey = Buffer.from(process.env.NOLORA_UPDATER_PUBLIC_KEY ?? '', 'base64').toString('utf8').trimEnd().split(/\r?\n/)[1];
if (!publicKey) throw new Error('Set NOLORA_UPDATER_PUBLIC_KEY to the contents of the Tauri .pub file.');

const assets = {
  'darwin-aarch64-app': 'Nolora.app.tar.gz',
  'windows-x86_64-nsis': `Nolora_${version}_x64-setup.exe`,
  'windows-x86_64-msi-en-US': `Nolora_${version}_x64_en-US.msi`,
  'windows-x86_64-msi-zh-CN': `Nolora_${version}_x64_zh-CN.msi`,
  'linux-x86_64-appimage': `Nolora_${version}_amd64.AppImage`,
  'linux-x86_64-deb': `Nolora_${version}_amd64.deb`,
};

const scratch = mkdtempSync(join(directory, '.minisign-'));
const platforms = {};
try {
  for (const [platform, filename] of Object.entries(assets)) {
    const path = join(directory, filename);
    if (!statSync(path).size) throw new Error(`${filename} is empty.`);

    const signature = readFileSync(`${path}.sig`, 'utf8').trim();
    const decoded = Buffer.from(signature, 'base64').toString('utf8');
    const trustedComment = decoded.split(/\r?\n/)[2];
    if (!trustedComment?.endsWith(`\tfile:${filename}\tversion:${version}`)) {
      throw new Error(`${filename}.sig must bind the exact filename and version ${version}.`);
    }

    const signatureFile = join(scratch, `${filename}.minisig`);
    writeFileSync(signatureFile, decoded);
    execFileSync('minisign', ['-Vm', path, '-x', signatureFile, '-P', publicKey, '-q'], { stdio: 'inherit' });
    platforms[platform] = { url: `${release}/${encodeURIComponent(filename)}`, signature };
  }
  writeFileSync(join(directory, 'latest.json'), `${JSON.stringify({ version, notes, platforms }, null, 2)}\n`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
