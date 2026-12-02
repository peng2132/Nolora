import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

assert.equal(process.platform, 'win32');
const site = 'https://nolora.app/';
const name = 'Nolora_0.1.6_x64-setup.exe';
const url = 'https://github.com/peng2132/Nolora/releases/download/v0.1.6/' + name;
const sha256 = process.env.INSTALLER_SHA256;
assert.match(sha256, /^[a-f0-9]{64}$/);
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const context = await browser.newContext({ locale: 'zh-CN', acceptDownloads: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(site, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.evaluate(() => navigator.userAgentData.platform), 'Windows');
  await page.waitForFunction(expected => {
    const links = Array.from(document.querySelectorAll('[data-primary-download]'));
    return links.length === 2 && links.every(link => link.href === expected);
  }, url);
  for (const link of await page.locator('[data-primary-download]').all()) {
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.equal(download.suggestedFilename(), name);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(await download.path())) digest.update(chunk);
    assert.equal(digest.digest('hex'), sha256);
    assert.equal(page.url(), site);
    if (process.env.RETAIN_DOWNLOAD === 'true') await copyFile(await download.path(), join(process.env.RUNNER_TEMP, name));
    console.log((await link.innerText()).trim(), 'downloaded', name, sha256);
  }
  await context.close();
} finally {
  await browser.close();
}
