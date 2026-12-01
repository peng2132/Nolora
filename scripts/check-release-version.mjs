import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { languages, loadLocale } from '../web/src/locales/index.js';

const tag = process.argv[2] ?? '';
if (!/^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(tag)) {
  console.error('Pass a release tag in the form vMAJOR.MINOR.PATCH.');
  process.exit(1);
}

const version = tag.slice(1);
const problems = [];
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const npmLock = readJson('package-lock.json');
const cargo = JSON.parse(execFileSync('cargo', [
  'metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--format-version', '1',
  '--no-deps', '--locked',
], { encoding: 'utf8' }));
const cargoRoot = readFileSync('src-tauri/Cargo.lock', 'utf8').split(/^\[\[package\]\]$/m)
  .find(block => /^name = "nolora"$/m.test(block) && !/^source = /m.test(block));

const versions = {
  'package.json': readJson('package.json').version,
  'package-lock.json': npmLock.version,
  'package-lock.json root package': npmLock.packages?.['']?.version,
  'src-tauri/tauri.conf.json': readJson('src-tauri/tauri.conf.json').version,
  'src-tauri/Cargo.toml': cargo.packages.find((pkg) => pkg.name === 'nolora')?.version,
  'src-tauri/Cargo.lock root package': cargoRoot?.match(/^version = "([^"]+)"$/m)?.[1],
};
for (const [path, actual] of Object.entries(versions)) {
  if (actual !== version) problems.push(`${path} has version ${actual ?? '(missing)'}. Expected ${version}.`);
}

// The release page shows this file ahead of the download notes, so it is written and reviewed with the version change.
const notesPath = `docs/releases/${tag}.md`;
if (!existsSync(notesPath)) {
  problems.push(`${notesPath} is missing. Write what changed for users under "## 更新内容" and "## What's new".`);
} else {
  const notes = readFileSync(notesPath, 'utf8');
  const sections = notes.split(/^## +/m).slice(1).map((section) => {
    const [title, ...body] = section.split('\n');
    return [title.trim(), body.join('\n')];
  });
  const expected = ['更新内容', "What's new"];
  if (sections.map(([title]) => title).join('|') !== expected.join('|')) {
    problems.push(`${notesPath} must contain exactly the sections "## 更新内容" and "## What's new", in that order.`);
  }
  for (const [title, body] of sections) {
    if (expected.includes(title) && !/^- \S/m.test(body)) problems.push(`${notesPath} has no list items under "## ${title}".`);
  }
  const generated = notes.match(/What's Changed|New Contributors|Full Changelog|\/compare\/|\/pull\/\d+|\bby @\w+/);
  if (generated) problems.push(`${notesPath} contains "${generated[0]}". Describe the changes in plain words, without pull request lists, contributor lists, or changelog links.`);
}

// The website names the current version next to its download links.
function checkSiteLabel(path, label) {
  const shown = typeof label === 'string'
    ? label.match(/^\s*(v\d+\.\d+\.\d+) · <a href="https:\/\/github\.com\/[^"]+\/releases"/)?.[1]
    : undefined;
  if (shown !== tag) problems.push(`${path} shows ${shown ?? '(missing)'} beside the download links. Expected ${tag}.`);
}
const site = readFileSync('web/index.html', 'utf8');
const chineseLabel = site.match(/<p\b[^>]*\bdata-i18n="dl\.fine"[^>]*>([\s\S]*?)<\/p>/)?.[1];
const installers = {
  mac: `Nolora_${version}_aarch64.dmg`,
  win: `Nolora_${version}_x64-setup.exe`,
  linux: `Nolora_${version}_amd64.AppImage`,
};
const links = [...site.matchAll(/<a\b[^>]*>/g)].map(match => match[0]);
for (const [os, installer] of Object.entries(installers)) {
  const expected = `https://github.com/peng2132/Nolora/releases/download/${tag}/${installer}`;
  const downloads = links.filter(link => link.match(/\sdata-os="([^"]+)"/)?.[1] === os);
  if (downloads.length !== 1 || downloads[0].match(/\shref="([^"]+)"/)?.[1] !== expected) {
    problems.push(`web/index.html must link the ${os} download directly to ${expected}.`);
  }
}
for (const { code } of languages) {
  const label = (await loadLocale(code)).page?.['dl.fine'];
  if (code === 'zh-CN') {
    checkSiteLabel('web/index.html', chineseLabel);
    if (label !== undefined) checkSiteLabel('web/src/locales/zh-CN.js', label);
  } else {
    checkSiteLabel(`web/src/locales/${code}.js`, label);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

console.log(`Project versions, release notes, and the website match ${tag}.`);
