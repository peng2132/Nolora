import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
const { APPDATA, RUNNER_TEMP, VISUAL_APP, TEST_VERSION }=process.env;
assert.ok(process.env.GITHUB_ACTIONS==='true' && process.platform==='win32' && VISUAL_APP && APPDATA && RUNNER_TEMP);
const appData=join(APPDATA,'app.nolora.desktop'), id=randomUUID(), data=join(appData,'libraries',id);
const folder=join(RUNNER_TEMP,'读书手记'), output=join(RUNNER_TEMP,'native-view');
await Promise.all([mkdir(join(folder,'读书笔记'),{recursive:true}), mkdir(data,{recursive:true}), mkdir(output,{recursive:true})]);
const path=await realpath(folder), first='读书笔记/雨天读书.md', second='读书笔记/书目摘录.md';
await Promise.all([
  writeFile(join(folder,first),'# 雨天读书\n\n雨声渐停，窗边的书翻到了新的一页。\n\n## 这一周的阅读\n\n- 上午整理了散文摘录\n- 下午补写两条读书札记\n'),
  writeFile(join(folder,second),'# 书目摘录\n\n一些摘录。\n'),
  writeFile(join(appData,'language.json'),JSON.stringify('zh-CN')),
  writeFile(join(appData,'libraries.json'),JSON.stringify({active:id,locations:[{id,identity:win32.toNamespacedPath(path).toLowerCase(),path}]})),
  writeFile(join(data,'preferences.json'),JSON.stringify({recent:[first],favorites:[],lastPath:first,draftId:null})),
]);
const proc=spawn(VISUAL_APP,[],{stdio:'ignore',env:{...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=39148'}});
let browser;
try {
  const url='http://127.0.0.1:39148', deadline=Date.now()+90000;
  while(Date.now()<deadline && !browser) {
    try {
      const targets=await (await fetch(url+'/json/list',{signal:AbortSignal.timeout(1500)})).json();
      if (targets.some(t=>t.type==='page' && /tauri\.localhost/.test(t.url))) browser=await chromium.connectOverCDP(url,{timeout:10000});
    } catch {}
    if (!browser) await delay(400);
  }
  assert.ok(browser);
  let page;
  const attached=Date.now()+30000;
  while (!page && Date.now()<attached) {
    page=browser.contexts().flatMap(context=>context.pages()).find(p=>/tauri\.localhost/.test(p.url()));
    if (!page) await delay(250);
  }
  assert.ok(page,'The app target must attach to the Edge automation session.');
  page.setDefaultTimeout(15000);
  await page.locator('.cm-content').waitFor();
  await page.waitForFunction(()=>document.documentElement.lang==='zh-CN');
  assert.equal((await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('update_info'))).version,TEST_VERSION);
  console.log('Windows client size and scale',await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]));
  async function capture(name) {
    await page.mouse.move(0,0);
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));});
    await promisify(execFile)('pwsh.exe',['-NoProfile','-File','scripts/capture-window.ps1','-OutputFile',join(output,name+'.png')]);
  }
  await page.emulateMedia({colorScheme:'light'});
  await capture('editor');
  if (TEST_VERSION === '0.1.7') {
    const toolbar = page.getByRole('button', { name: '插入内容', exact: true });
    assert.equal((await toolbar.innerText()).trim(), '');
    await toolbar.click();
    await page.locator('.insert-menu input').waitFor();
    await page.keyboard.press('Escape');
    const sidebar = page.locator('#library-navigation');
    if (!await sidebar.isVisible()) await page.locator('.list-sidebar-toggle:visible, .sidebar-reopen:visible').first().click();
    const search = sidebar.getByRole('button', { name: '搜索笔记', exact: true });
    const actions = await sidebar.locator('.sidebar-top-actions').boundingBox();
    assert.ok((await search.boundingBox()).y >= actions.y + actions.height);
    const resizer = page.locator('.pane-resizer-sidebar');
    if (await resizer.isVisible()) {
      await resizer.press('Home');
      await page.waitForFunction(() => document.querySelector('#library-navigation').getBoundingClientRect().width === 184);
      assert.ok(await search.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.equal(await search.locator('kbd').isVisible(), false);
      await capture('narrow-search');
      await resizer.press('Enter');
    }
    await search.click();
    await page.getByRole('combobox').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('combobox').waitFor({ state: 'hidden' });
    await page.locator('.cm-content').getByText('雨声渐停，窗边的书翻到了新的一页。', { exact: true }).click();
    assert.ok(await page.locator('.cm-content').evaluate(el => el.contains(document.activeElement)));
    console.log('The installed Chinese UI opens insert and search, and keeps the search label on its own row.');
  }
  await page.keyboard.press('Control+w');
  await page.locator('.empty-document-actions').waitFor();
  await capture('empty');
  await page.evaluate(({id,first,second})=>localStorage.setItem('nolora.tabs.'+id,JSON.stringify([{path:first},{path:second}])),{id,first,second});
  await page.reload();
  await page.getByRole('tablist').waitFor();
  await page.getByRole('tablist').getByTitle(first,{exact:true}).click();
  await page.locator('.cm-content').waitFor();
  await capture('tabs-light');
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await capture('tabs-dark');
  await promisify(execFile)('pwsh.exe',['-NoProfile','-File','scripts/capture-taskbar.ps1','-OutputFile',join(output,'taskbar.png')]);
  const icons = await promisify(execFile)('pwsh.exe',['-NoProfile','-File','scripts/windows-shell-icons.ps1','-App',VISUAL_APP,'-OutputFile',join(output,'shell-icons.png')],{timeout:30000});
  console.log('Compared installed icons with the Windows shell.', icons.stdout.trim());
} finally {
  await browser?.close().catch(()=>{});
  proc.kill();
}
