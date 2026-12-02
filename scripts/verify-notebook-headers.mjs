import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
const { APPDATA, RUNNER_TEMP, VISUAL_APP }=process.env;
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
let browser, page;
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
  const attached=Date.now()+30000;
  while (!page && Date.now()<attached) {
    page=browser.contexts().flatMap(context=>context.pages()).find(p=>/tauri\.localhost/.test(p.url()));
    if (!page) await delay(250);
  }
  assert.ok(page,'The app target must attach to the Edge automation session.');
  page.setDefaultTimeout(15000);
  await page.locator('.cm-content').waitFor();
  await page.waitForFunction(()=>document.documentElement.lang==='zh-CN');
  if (process.env.TEST_VERSION) {
    const info = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('update_info'));
    assert.equal(info.version, process.env.TEST_VERSION);
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const showSidebar = async () => {
    const sidebar = page.locator('#library-navigation');
    if (!await sidebar.isVisible()) await page.locator('.list-sidebar-toggle:visible, .sidebar-reopen:visible').first().click();
    return sidebar;
  };
  await page.bringToFront();
  await page.locator('.cm-content').getByText('雨声渐停，窗边的书翻到了新的一页。',{exact:true}).click();
  const sidebar = await showSidebar();
  const library = sidebar.getByRole('button', { name: '读书手记', exact: true });
  await library.focus();
  await page.waitForFunction(() => document.activeElement?.matches('.workspace-trigger'));
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: '打开笔记库…' }).waitFor();
  await page.keyboard.press('Escape');
  await sidebar.getByRole('button', { name: '全部笔记', exact: true }).click();
  const menu = page.getByRole('button', { name: '列表选项', exact: true });
  await menu.press('Enter');
  await page.getByRole('menuitem', { name: '按笔记名称', exact: true }).press('Enter');
  await menu.press('Enter');
  await page.getByRole('menuitem', { name: '关闭列表', exact: true }).click();
  await page.locator('.note-list').waitFor({state:'hidden'});
  assert.ok((await page.locator('.cm-content').innerText()).includes('雨声渐停'));
  await (await showSidebar()).getByRole('button', { name: '全部笔记', exact: true }).click();
  for (const colorScheme of ['light','dark']) {
    await page.emulateMedia({colorScheme});
    await page.locator('html.windows-native-root[data-theme="' + colorScheme + '"]').waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
    });
    await page.screenshot({path:join(output, colorScheme + '-workspace.png')});
  }
  if (process.env.CAPTURE_SHELL_ICONS === '1') {
    const shell = execFileSync('pwsh.exe', ['-NoProfile', '-File', 'scripts/capture-taskbar.ps1', '-OutputFile', join(output,'taskbar.png')], { timeout: 30000,encoding:'utf8' });
    await writeFile(join(output,'taskbar-buttons.txt'),shell);
    execFileSync('pwsh.exe', ['-NoProfile', '-File', 'scripts/windows-shell-icons.ps1', '-App', VISUAL_APP, '-OutputFile', join(output,'shell-icons.png')], { timeout: 30000 });
  }
  const create = page.locator('.list-header').getByRole('button', { name:'新建笔记', exact:true });
  await create.click();
  const editor = page.locator('.cm-content');
  await page.locator('.note-rows .note-row.active[title="未命名.md"]').waitFor();
  await page.waitForFunction(() => {
    const editable = document.querySelector('.cm-content[contenteditable=true]');
    return editable && !editable.cmTile.root.view.state.doc.toString().includes('雨声渐停');
  });
  await editor.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('合成笔记保存验证');
  await page.waitForFunction(() => document.querySelector('.cm-content').cmTile.root.view.state.doc.toString().includes('合成笔记保存验证'));
  await page.keyboard.press('Control+s');
  let saved;
  for (let attempt=0;attempt<40 && !saved;attempt++) {
    for (const item of await readdir(folder,{recursive:true})) {
      if (item.endsWith('.md') && (await readFile(join(folder,item),'utf8')).includes('合成笔记保存验证')) { saved=item; break; }
    }
    if (!saved) await delay(250);
  }
  assert.ok(saved,'Typing and saving must reach a real Markdown file.');
  const savedTitle = await page.locator('.note-rows .note-row.active').getAttribute('title');
  await page.locator('.note-rows .note-row').filter({hasText:'书目摘录'}).click();
  await page.waitForFunction(() => document.querySelector('.cm-content')?.cmTile.root.view.state.doc.toString().includes('一些摘录'));
  await page.locator('.note-rows .note-row').filter({hasText:'未命名'}).click();
  await page.waitForFunction(() => document.querySelector('.cm-content')?.cmTile.root.view.state.doc.toString().includes('合成笔记保存验证'));
  assert.equal(await page.locator('.note-rows .note-row.active').getAttribute('title'), savedTitle);
  await page.emulateMedia({forcedColors:'active'});
  const active = page.locator('.note-rows .note-row.active');
  assert.equal(await active.evaluate(el => getComputedStyle(el).outlineStyle),'solid');
  await page.screenshot({path:join(output,'high-contrast.png'),animations:'disabled'});
  assert.deepEqual(errors,[]);
  console.log('Verified library and list menus, sorting, closing and reopening the list, both color schemes, and a newly saved Markdown file.');
} catch (error) {
  if (page) {
    await page.screenshot({path:join(output,'failure.png')}).catch(()=>{});
    console.log(await page.evaluate(()=>({
      width:innerWidth,height:innerHeight,lang:document.documentElement.lang,
      focus:[document.activeElement?.tagName,document.activeElement?.className,document.activeElement?.getAttribute('aria-label')],
      menu:[...document.querySelectorAll('[role="menuitem"]')].map(x=>x.textContent),
      expanded:document.querySelector('.workspace-trigger')?.getAttribute('aria-expanded'),
      header:document.querySelector('.sidebar-top')?.textContent, readable:document.querySelector('.cm-content')?.innerText?.slice(0,60)
    })).catch(()=>null));
  }
  throw error;
} finally {
  await browser?.close().catch(()=>{});
  proc.kill();
}
