import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const tauriDir = new URL('../src-tauri/', import.meta.url);
const { bundle } = JSON.parse(readFileSync(new URL('tauri.conf.json', tauriDir), 'utf8'));
const installerFile = (path) => readFileSync(new URL(path, tauriDir), 'utf8');

test('the DMG artwork fits below the title bar and the Finder icons are centered as a pair', () => {
  const { background, windowSize, appPosition, applicationFolderPosition } = bundle.macOS.dmg;
  const png = readFileSync(new URL(background, tauriDir));
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), windowSize.width);
  assert.ok(png.readUInt32BE(20) + 32 <= windowSize.height);
  assert.equal(appPosition.x + applicationFolderPosition.x, windowSize.width);
  assert.equal(appPosition.y, applicationFolderPosition.y);
});

test('both Windows installer languages supply their own wizard text', () => {
  const { nsis, wix } = bundle.windows;
  const hookKeys = [...installerFile(nsis.installerHooks).matchAll(/\$\((\w+)\)/g)].map(([, key]) => key);
  const wixKeys = ['WelcomeDlgTitle', 'WelcomeDlgDescription', 'InstallDirDlgTitle',
    'InstallDirDlgDescription', 'ExitDialogTitle', 'ExitDialogDescription', 'LaunchApp'];
  const locales = [
    { nsisName: 'English', nsisMacro: 'ENGLISH', wixName: 'en-US', chinese: false },
    { nsisName: 'SimpChinese', nsisMacro: 'SIMPCHINESE', wixName: 'zh-CN', chinese: true },
  ];
  assert.equal(nsis.displayLanguageSelector, true);
  assert.deepEqual(nsis.languages, locales.map(({ nsisName }) => nsisName));

  const messageKeys = locales.map(({ nsisName, nsisMacro, wixName, chinese }) => {
    const nsisText = installerFile(nsis.customLanguageFiles[nsisName]);
    const messages = [...nsisText.matchAll(/^LangString (\w+) \$\{LANG_(\w+)\} "(.+)"$/gm)];
    const keys = messages.map(([, key]) => key);
    assert.equal(new Set(keys).size, keys.length, nsisName);
    assert.ok(hookKeys.every((key) => keys.includes(key)), nsisName);
    for (const [, key, macro, text] of messages) {
      assert.equal(macro, nsisMacro, key);
      assert.equal(/\p{Script=Han}/u.test(text), chinese, key);
    }

    const wixText = installerFile(wix.language[wixName].localePath);
    assert.ok(wixText.includes(`Culture="${wixName}"`));
    const wixMessages = new Map([...wixText.matchAll(/<String Id="(\w+)">([^<]+)<\/String>/g)]
      .map(([, key, text]) => [key, text]));
    for (const key of wixKeys) {
      assert.ok(wixMessages.has(key), key);
      assert.equal(/\p{Script=Han}/u.test(wixMessages.get(key)), chinese, key);
    }
    return keys.sort();
  });
  assert.deepEqual(messageKeys[0], messageKeys[1]);
});
