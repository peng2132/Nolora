import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const { GITHUB_ACTIONS, TEST_APP, TEST_NOTE, TEST_FROM, TEST_VERSION, TEST_INSTALLER, TEST_DEB_NAME, TEST_UPDATED_SHA } = process.env;
const phase = process.argv[2];
assert.ok(GITHUB_ACTIONS === 'true' && process.platform === 'linux' && ['defer','install','reopen'].includes(phase));
const endpoint = 'http://127.0.0.1:39148';
async function request(method, path, data) {
  const res = await fetch(endpoint + path, {method, headers:{'Content-Type':'application/json'},
    body:data === undefined ? undefined : JSON.stringify(data), signal:AbortSignal.timeout(35000)});
  const {value} = await res.json();
  if (!res.ok || value?.error) throw Error(JSON.stringify(value));
  return value;
}
async function waitFor(label, fn, seconds=65) {
  const deadline = Date.now() + seconds * 1000;
  let error;
  while (Date.now() < deadline) {
    try { const found = await fn(); if (found) return found; } catch (e) { error = e; }
    await pause(250);
  }
  throw Error('Timed out waiting for ' + label, {cause:error});
}
function appProcesses() {
  const table = execFileSync('ps',['-u',process.env.USER,'-o','pid=,stat=,comm='],{encoding:'utf8'});
  return table.trim().split('\n').map(line => line.trim().split(/\s+/))
    .filter(([,state,name]) => name === 'nolora' && !state.startsWith('Z')).map(([pid])=>Number(pid));
}
await waitFor('WebKitWebDriver',()=>request('GET','/status'));
const session = await request('POST','/session',{capabilities:{alwaysMatch:{'webkitgtk:browserOptions':{binary:TEST_APP,args:[]}},firstMatch:[{}]}});
const base = '/session/' + session.sessionId;
const evaluate = (script,args=[]) => request('POST',base+'/execute/sync',{script,args});
const asynchronous = (script,args=[]) => request('POST',base+'/execute/async',{script,args});
const ready = selector => evaluate('return Boolean(document.querySelector(arguments[0]))',[selector]);
const text = selector => evaluate('return document.querySelector(arguments[0])?.textContent ?? ""',[selector]);
const click = selector => evaluate('const button=document.querySelector(arguments[0]); if (!button) return false; button.click(); return true;',[selector]);
const clickNamed = (parent,label) => evaluate(`
  const button=[...document.querySelectorAll(arguments[0]+' button')].find(b=>b.textContent.trim()===arguments[1]);
  if (!button) return false;
  button.click(); return true;`,[parent,label]);
const disk = () => readFile(TEST_NOTE,'utf8');
async function append(value) {
  assert.equal(await evaluate(`
    const editor = document.querySelector('.cm-content');
    editor.focus();
    const line=editor.querySelector('.cm-line:last-child');
    const range=document.createRange(); range.selectNodeContents(line); range.collapse(false);
    const selection=window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return document.execCommand('insertText',false,arguments[0]);`,[value]),true);
}
async function close() {
  await evaluate("void window.__TAURI_INTERNALS__.invoke('finish_close',{restart:false}); return true").catch(()=>{});
}
const deferred='Text after choosing Later.';
const modified='Text saved by the installer.';
try {
  await waitFor('the real note',async()=>(await text('.cm-content')).includes('Release verification note.'));
  await waitFor('first launch',()=>evaluate('return !document.documentElement.dataset.intro'));
  const version=await asynchronous("const cb=arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke('update_info').then(info=>cb(info.version),()=>cb(null));");
  assert.equal(version,phase==='reopen' ? TEST_VERSION : TEST_FROM);
  if (phase === 'reopen') {
    const current=await text('.cm-content');
    assert.ok(current.includes(deferred) && current.includes(modified));
    assert.ok((await disk()).includes(modified));
    console.log('Reopened the same saved Markdown in the updated app.',version,TEST_INSTALLER);
    await close();
  } else {
    await evaluate("document.querySelector('.cm-content').focus(); return true;");
    await waitFor('the new version in the update card',async()=>(await text('.update-card-title')).includes(TEST_VERSION));
    assert.ok(await evaluate("return document.querySelector('.cm-content').contains(document.activeElement)"));
    if (phase==='defer') {
      assert.ok(await click('.update-card button[aria-haspopup="dialog"]'));
      await waitFor('published notes',async()=>(await text('.update-notes-body')).includes('Windows'));
      assert.ok(await clickNamed('.update-notes-footer','Later'));
      await waitFor('update card and dialog dismissal',async()=>!await ready('.update-card,.update-notes-dialog'));
      await append(deferred);
      await waitFor('autosave after deferring',async()=>(await disk()).includes(deferred));
      console.log('The update card preserved focus, displayed notes, and allowed further editing.');
      await close();
    } else {
      const original=appProcesses();
      assert.ok(original.length);
      await append(modified);
      assert.ok(await clickNamed('.update-card','Install and restart'));
      await waitFor('the updated package and a relaunched process',async()=>{
        const next=appProcesses().filter(pid=>!original.includes(pid));
        if (!next.length) return false;
        if (TEST_INSTALLER==='deb') {
          if(execFileSync('dpkg-query',['-W','-f=${Version}',TEST_DEB_NAME],{encoding:'utf8'}).trim()!==TEST_VERSION) return false;
        } else if (createHash('sha256').update(await readFile(TEST_APP)).digest('hex')!==TEST_UPDATED_SHA) return false;
        assert.ok((await disk()).includes(modified));
        console.log('The app installed the public update and relaunched.', next, TEST_INSTALLER);
        for(const pid of next) process.kill(pid,'SIGTERM');
        return true;
      },150);
    }
  }
} catch(error) {
  console.log('Desktop state during',phase,await evaluate("return document.body.innerText.slice(-1200)").catch(()=> 'window has closed'));
  console.log('Active app processes',appProcesses());
  throw error;
} finally {
  await request('DELETE',base).catch(()=>{});
  await waitFor('the disposable app to close',()=>appProcesses().length===0,18);
}
