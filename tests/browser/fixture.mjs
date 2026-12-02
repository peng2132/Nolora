import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let server, browser, directory, origin;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'nolora-browser-'));
  server = await createServer({
    cacheDir: join(directory, 'vite'),
    optimizeDeps: { include: ['@tauri-apps/api/window'] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  });
  await server.listen();
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: process.env.NOLORA_BROWSER_CHANNEL });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

export const note = (path, title = path.replace(/.*\/|\.md$/g, '')) => ({
  path, title, tags: [], links: [], modified: 42, revision: 'initial',
});

// The desktop IPC is the only replaced boundary. React, Radix, CodeMirror and the search worker are real.
function installHost(spec) {
  const sessionId = 'regression-vault';
  const defaultPath = spec.notes[0]?.path ?? null;
  const preferences = { recent: [], favorites: [], folderOrder: [], lastPath: defaultPath, draftId: null };
  const notes = spec.notes.map(item => ({ ...item }));
  const folders = [...spec.folders];
  const documents = { ...spec.documents };
  const documentAt = path => ({
    path, draftId: 'draft-' + path, editSeq: 0, baseRevision: 'initial',
    format: { bom: false, lineEnding: 'lf' }, text: documents[path] ?? 'Test body\n',
    writable: true, recovered: false, problem: null,
  });
  const workspace = () => ({
    vault: { vaultId: 'fixture', sessionId, name: spec.vaultName ?? 'Regression fixture', path: '/fixture', writable: true, preferences },
    document: defaultPath ? documentAt(defaultPath) : null, notice: null,
  });
  const callbacks = new Map();
  const events = new Map();
  const jobs = new Map();
  const pending = [];
  const calls = [];
  const unexpected = [];
  const input = [];
  const sections = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
  const image = Array.from(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
  let locale = spec.locale;
  let previewReads = 0;
  let generation = 1;
  let callbackId = 0;
  let cancelFolderPicker = spec.cancelFirstPick;
  window.fixture = {
    calls, unexpected, input,
    get previewReads() { return previewReads; },
    allowSave() { spec.updateSaveError = false; },
    emit(event, payload) {
      for (const [id, handler] of events) {
        if (handler === event) callbacks.get(id)?.({ event, id, payload });
      }
    },
    finish(command, key, value) {
      const index = pending.findIndex(item => item.command === command && item.key === key);
      if (index < 0) throw new Error('No pending request for ' + command + ' ' + key);
      pending.splice(index, 1)[0].resolve(value);
    },
  };
  const hold = (command, key) => new Promise(resolve => pending.push({ command, key, resolve }));
  window.isTauri = true;
  if (spec.platform) Object.defineProperty(navigator, 'platform', { configurable: true, value: spec.platform });
  if (spec.mac) {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
    window.webkit = { messageHandlers: { noloraInput: { postMessage: value => input.push(value) } } };
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => events.delete(id) };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback(handler) { callbacks.set(++callbackId, handler); return callbackId; },
    async invoke(command, args = {}) {
      calls.push({ command, args });
      switch (command) {
        case 'plugin:event|listen': events.set(args.handler, args.event); return args.handler;
        case 'plugin:event|unlisten': return;
        case 'plugin:window|close': window.fixture.emit('request-close'); return;
        case 'ack_close': return;
        case 'app_locale': return locale;
        case 'set_locale': locale = args.locale; return;
        case 'update_info': return spec.updater ?? null;
        case 'plugin:updater|check':
          return spec.updater ? { rid: 81, currentVersion: spec.updater.version, version: '0.1.2',
            body: spec.updateNotes, rawJson: {} } : null;
        case 'plugin:updater|download': return spec.holdUpdateDownload ? hold(command, 'update') : 82;
        case 'plugin:updater|install': case 'plugin:resources|close': case 'finish_close': case 'open_external': return;
        case 'load_secret': return null;
        case 'store_secret': case 'set_window_theme': case 'refresh_library': case 'checkpoint_draft': case 'confirm_save': return;
        case 'restore_workspace':
          return spec.firstLaunch ? { vault: null, document: null, notice: spec.restoreNotice ?? null } : workspace();
        case 'open_vault':
          if (cancelFolderPicker) {
            cancelFolderPicker = false;
            return null;
          }
          return workspace();
        case 'catalog': return structuredClone({ notes, folders, generation, indexing: false, skipped: 0 });
        case 'search_notes': return spec.metadata ?? null;
        case 'list_dir': return { notes: notes.filter(item => sections(item.path) === args.path),
          folders: folders.filter(path => sections(path) === args.path), next: null };
        case 'read_doc': return documentAt(args.path);
        case 'disk_revision': return 'initial';
        case 'save_doc':
          if (spec.updateSaveError) throw new Error('Fixture note could not be saved');
          documents[args.snapshot.path] = args.snapshot.text;
          return { id: 'commit', editSeq: args.snapshot.editSeq, revision: 'initial' };
        case 'render_preview':
          previewReads++;
          return { path: args.path, editSeq: args.editSeq, html: '<p>' + args.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</p>' };
        case 'start_search': jobs.set(args.queryId, args); return;
        case 'cancel_search': return;
        case 'next_matches': {
          const { mode, query } = jobs.get(args.queryId);
          if (spec.heldQueries.includes(query)) return hold(command, query);
          const matches = mode === 'body'
            ? (spec.matches[query] ?? [])
            : notes.filter(item => item.title.toLowerCase().includes(query.toLowerCase())).map(({ path }) => ({ path, line: null }));
          return { queryId: args.queryId, status: 'complete', matches, skipped: 0 };
        }
        case 'picgo_upload_temp': return hold(command, args.endpoint ?? args.url);
        case 'fetch_remote_image': return image;
        case 'asset_version': return 'initial';
        case 'resolve_asset': return image;
        case 'set_folder_order': {
          const parent = sections(args.order[0]);
          preferences.folderOrder = [...preferences.folderOrder.filter(path => sections(path) !== parent), ...args.order];
          return preferences.folderOrder;
        }
        case 'change_folder': {
          const relocate = path => path === args.path || path.startsWith(args.path + '/')
            ? args.to + path.slice(args.path.length) : path;
          folders.splice(0, folders.length, ...folders.map(relocate));
          for (const item of notes) {
            const from = item.path;
            item.path = relocate(item.path);
            if (from !== item.path && documents[from] !== undefined) {
              documents[item.path] = documents[from];
              delete documents[from];
            }
          }
          preferences.lastPath = relocate(preferences.lastPath);
          preferences.folderOrder = [...preferences.folderOrder.map(relocate).filter(path => !args.moveOrder?.includes(path)),
            ...args.moveOrder ?? []];
          return { notice: null, generation: ++generation };
        }
        default: unexpected.push(command); throw new Error('Unexpected Tauri command: ' + command);
      }
    },
  };
}

export async function withPage(spec, run) {
  // Motion is off unless a case is about an animation itself (`motion`).
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: spec.motion ? 'no-preference' : 'reduce' });
  const page = await context.newPage();
  // A cold Vite transform can take longer than subsequent UI interactions.
  page.setDefaultNavigationTimeout(15_000);
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.addInitScript(installHost, {
    locale: 'en', notes: [note('Startup.md')], folders: [], documents: {}, heldQueries: [], matches: {}, ...spec,
  });
  if (spec.storage) await page.addInitScript(entries => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, spec.storage);
  if (spec.languages) await page.addInitScript(languages => {
    Object.defineProperty(navigator, 'languages', { value: languages });
  }, spec.languages);
  try {
    await page.goto(origin);
    await page.locator(spec.firstLaunch ? '.library-welcome button' : spec.notes?.length === 0 ? '.empty-document' : '.cm-content').waitFor();
    await run(page, requests);
    assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

export const waitForCall = (page, command, key, value) => page.waitForFunction(
  ([name, key, value]) => window.fixture.calls.some(call => call.command === name && (key === null || call.args[key] === value)),
  [command, key ?? null, value ?? null],
);
