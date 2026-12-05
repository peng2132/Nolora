import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a disposable GitHub runner.');
const { RUNNER_TEMP, CARGO_TARGET_DIR, GITHUB_SHA } = process.env;
assert.ok(RUNNER_TEMP && CARGO_TARGET_DIR && GITHUB_SHA);
const root = join(RUNNER_TEMP, 'workspace-smoke');
const dist = join(root, 'dist');
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const id = 'app.nolora.workspace.smoke';
const title = 'Nolora Workspace Smoke';
const assets = join(root, '测试笔记库', 'assets');

if (process.argv[2] === 'prepare') {
  const html = join(dist, 'index.html');
  const source = await readFile(html, 'utf8');
  assert.ok(source.includes('</body>'));
  await writeFile(html, source.replace('</body>', '<script type="module" src="/workspace-smoke.js"></script></body>'));
  await copyFile('tests/native/workspace-smoke-driver.js', join(dist, 'workspace-smoke.js'));
  await writeFile(join(root, 'app.json'), JSON.stringify({
    productName: title, identifier: id, build: { beforeBuildCommand: '', frontendDist: relative(join(process.cwd(), 'src-tauri'), dist).replaceAll('\\', '/') },
  }));
} else {
  assert.equal(process.argv[2], 'run');
  const library = join(root, '测试笔记库');
  const localData = join(root, 'data');
  const appData = mac ? join(homedir(), 'Library', 'Application Support', id)
    : windows ? join(process.env.APPDATA, id) : join(localData, id);
  const vaultId = randomUUID();
  const preferences = join(appData, 'libraries', vaultId);
  const captureDir = join(root, 'screens');
  await Promise.all([assets, join(library, '写作'), join(library, '资料'), preferences, captureDir].map(directory => mkdir(directory, { recursive: true })));
  const path = await realpath(library);
  const meta = await stat(path, { bigint: true });
  const identity = windows ? win32.toNamespacedPath(path).toLowerCase() : String(meta.dev) + ':' + String(meta.ino);
  const first = '写作/Zebra.md';
  const notes = {
    [first]: '# Zebra 写作计划\n\n第一处标记留在提纲里。\n\n第二处标记在复盘段落。\n\n第三处标记提醒我继续写。\n',
    '写作/Apricot.md': '# Apricot 写作提纲\n\n下周的写作题目。',
    '资料/Zebra.md': '# Zebra 会议记录\n\n记录讨论要点。',
    '资料/Apricot.md': '# Apricot 阅读摘录\n\n摘一段值得再读的文字。',
  };
  for (const [name, contents] of Object.entries(notes)) {
    const target = join(library, name);
    const time = new Date(name.includes('Zebra') ? '2026-10-06T12:00:00Z' : '2026-10-05T12:00:00Z');
    await writeFile(target, contents);
    await utimes(target, time, time);
  }
  await Promise.all([
    writeFile(join(appData, 'language.json'), JSON.stringify('zh-CN')),
    writeFile(join(appData, 'libraries.json'), JSON.stringify({ active: vaultId, locations: [{ id: vaultId, identity, path }] })),
    writeFile(join(preferences, 'preferences.json'), JSON.stringify({ recent: [first], favorites: [], lastPath: first, draftId: null })),
  ]);

  const bin = mac ? join(CARGO_TARGET_DIR, 'debug', 'bundle', 'macos', title + '.app', 'Contents', 'MacOS', 'nolora')
    : join(CARGO_TARGET_DIR, 'debug', windows ? 'nolora.exe' : 'nolora');
  const processEnv = { ...process.env, XDG_DATA_HOME: localData, XDG_CACHE_HOME: join(root, 'cache') };
  const app = spawn(bin, [], { env: processEnv, stdio: 'inherit' });
  let launchError;
  app.on('error', error => { launchError = error; });
  const read = name => readFile(join(assets, 'workspace-' + name + '.txt'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  async function waitFor(name) {
    const until = Date.now() + 65000;
    while (Date.now() < until) {
      if (launchError) throw launchError;
      const failed = await read('fail');
      if (failed) throw new Error(failed);
      const data = await read(name);
      if (data) return data;
      if (app.exitCode !== null) throw new Error('The desktop app exited with ' + app.exitCode);
      await delay(160);
    }
    throw new Error('Timed out waiting for app stage ' + name);
  }
  const exec = promisify(execFile);
  async function screenshot(name) {
    const output = join(captureDir, name + '.png');
    if (windows) {
      await exec('pwsh', ['-NoProfile', '-File', 'tests/native/workspace-smoke-capture.ps1', '-OutputFile', output]);
    } else if (mac) {
      await exec('/usr/sbin/screencapture', ['-x', output]);
    } else {
      await exec('import', ['-window', 'root', output]);
    }
    assert.ok((await stat(output)).size > 1000);
  }
  try {
    for (const name of ['01-expanded', '02-folder-sort', '03-inherited-sort']) {
      await waitFor(name);
      await screenshot(name);
      await writeFile(join(assets, 'ack-' + name + '.txt'), 'captured');
      console.log('Captured ' + name);
    }
    const report = await waitFor('pass');
    console.log(process.platform + ' ' + process.arch + ' ' + GITHUB_SHA + ': ' + report);
    await writeFile(join(captureDir, 'result.txt'), report + '\n');
  } catch (error) {
    await screenshot('failure').catch(() => {});
    throw error;
  } finally {
    app.kill();
  }
}
