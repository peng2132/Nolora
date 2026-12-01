import { t } from './i18n';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { desktop } from './desktop';

// An upload in flight is shown by a widget, never by text: text would be autosaved into the note
// and stay there if the upload finished after the note was closed.
const addUpload = StateEffect.define<{ id: string; pos: number }>({
  map: (value, change) => ({ ...value, pos: change.mapPos(value.pos, 1) }),
});
const endUpload = StateEffect.define<string>();

export type UploadChoice = 'remote' | 'local' | 'cancel';
type Phase = { kind: 'busy'; cancel?: () => void } | { kind: 'ask'; choose: (choice: UploadChoice) => void };
interface Upload { label: string; image: boolean; phase: Phase; element?: HTMLElement }
// What each widget shows. Kept outside the editor state so a change of phase redraws the widget's
// own element instead of rebuilding the decorations.
const uploads = new Map<string, Upload>();

const cleanAlt = (alt: string) => alt.replace(/[\[\]\r\n]/g, '').trim();

function button(text: string, run: () => void, primary = false) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'cm-upload-action' + (primary ? ' primary' : '');
  element.textContent = text;
  element.addEventListener('mousedown', event => event.preventDefault());
  element.addEventListener('click', event => { event.preventDefault(); run(); });
  return element;
}

function draw(upload: Upload) {
  const frame = upload.element;
  if (!frame) return;
  const label = document.createElement('span');
  label.className = 'cm-live-image-label';
  const uploadName = upload.label || t(upload.image ? 'common.image' : 'block.attachment');
  if (upload.phase.kind === 'ask') {
    const { choose } = upload.phase;
    label.textContent = t('attachment.uploadImageHost', { label: uploadName });
    frame.replaceChildren(label, button(t('imageHosting.upload'), () => choose('remote'), true),
      button(t('attachment.saveLocallyOnly'), () => choose('local')), button(t('common.cancel'), () => choose('cancel')));
    frame.classList.add('asking');
    return;
  }
  frame.classList.remove('asking');
  const spinner = document.createElement('span');
  spinner.className = 'cm-live-image-spin';
  spinner.setAttribute('aria-hidden', 'true');
  label.textContent = t('attachment.uploading', { label: uploadName });
  const { cancel } = upload.phase;
  frame.replaceChildren(spinner, label, ...cancel ? [button(t('common.cancel'), cancel)] : []);
}

class UploadWidget extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: UploadWidget) { return this.id === other.id; }
  toDOM() {
    const frame = document.createElement('div');
    frame.className = 'cm-live-image uploading';
    frame.setAttribute('role', 'status');
    const upload = uploads.get(this.id);
    if (upload) {
      upload.element = frame;
      draw(upload);
    }
    return frame;
  }
  destroy(element: HTMLElement) {
    const upload = uploads.get(this.id);
    if (upload?.element === element) upload.element = undefined;
  }
  ignoreEvent() { return true; }
}

export const uploadField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(addUpload)) {
        const { id, pos } = effect.value;
        next = next.update({ add: [Decoration.widget({ widget: new UploadWidget(id), block: true, side: 1, id }).range(pos)] });
      } else if (effect.is(endUpload)) {
        next = next.update({ filter: (_from, _to, decoration) => decoration.spec.id !== effect.value });
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field),
});

/** Shows an upload spinner below the line at `at` (or the cursor) and returns its token. */
export function insertImageUploadPlaceholder(view: EditorView, alt = '', at?: number, image = true): string {
  const token = crypto.randomUUID();
  uploads.set(token, { label: cleanAlt(alt), image, phase: { kind: 'busy' } });
  const pos = view.state.doc.lineAt(at ?? view.state.selection.main.to).to;
  view.dispatch({ effects: addUpload.of({ id: token, pos }) });
  view.focus();
  return token;
}

function setPhase(token: string, phase: Phase) {
  const upload = uploads.get(token);
  if (!upload) return;
  upload.phase = phase;
  draw(upload);
}

/** Turns a placeholder into a question, and resolves with the answer. */
export const askUpload = (token: string) => new Promise<UploadChoice>(resolve => setPhase(token, { kind: 'ask', choose: resolve }));

/** Back to the spinner, with a 取消 button when `cancel` is given. */
export const showUploading = (token: string, cancel?: () => void) => setPhase(token, { kind: 'busy', cancel });

function insertMarkdown(view: EditorView, text: string) {
  const pos = view.state.selection.main.from;
  const line = view.state.doc.lineAt(pos);
  const needsNewline = pos > line.from && view.state.sliceDoc(line.from, pos).trim().length > 0;
  const insert = (needsNewline ? '\n' : '') + text + '\n';
  view.dispatch({ changes: { from: pos, to: view.state.selection.main.to, insert }, selection: { anchor: pos + insert.length }, userEvent: 'input' });
  view.focus();
}

/** Replaces an upload placeholder with `markdown` on a line of its own, or just removes it when that is null. */
export function resolveUpload(view: EditorView, token: string, markdown: string | null) {
  uploads.delete(token);
  let pos: number | null = null;
  view.state.field(uploadField, false)?.between(0, view.state.doc.length, (from, _to, decoration) => {
    if (decoration.spec.id !== token) return;
    pos = from;
    return false;
  });
  const effects = endUpload.of(token);
  if (!markdown || pos === null) {
    view.dispatch({ effects });
    // The placeholder's line was deleted meanwhile: put the result where the cursor is.
    if (markdown) insertMarkdown(view, markdown);
    return;
  }
  const { doc, selection } = view.state;
  const line = doc.lineAt(pos);
  const blank = !line.text.trim();
  // The result gets a line of its own under the line the upload started on.
  const from = blank ? line.from : line.to;
  const insert = (blank ? '' : '\n') + markdown + (line.to === doc.length ? '\n' : '');
  const length = doc.length - (line.to - from) + insert.length;
  // Keep typing below it when the cursor is still where the upload started.
  const follow = selection.main.empty && selection.main.head === pos;
  const below = line.to === doc.length ? from + insert.length : from + insert.length + 1;
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: follow ? { anchor: Math.min(below, length) } : undefined,
    effects,
    userEvent: 'input',
  });
}

export const imageMarkdown = (target: string, alt: string) => `![${cleanAlt(alt) || '图片'}](${target})`;
export const fileMarkdown = (target: string, name: string) =>
  '[' + (name.replace(/[\[\]\\\r\n]/g, ' ').trim() || '附件') + '](' + (/[\s()<>]/.test(target) ? '<' + target + '>' : target) + ')';

/** Replaces an upload spinner with the image, or just removes it when the upload failed. */
export function resolveImageUploadPlaceholder(view: EditorView, token: string, target: string | null, alt = '图片') {
  resolveUpload(view, token, target ? imageMarkdown(target, alt) : null);
}

/**
 * Delivers the link to the editor only while it can still accept changes to the originating note.
 * A link that cannot be inserted is copied to the clipboard.
 */
export function finishUpload(view: EditorView, live: boolean, token: string | null, markdown: string | null,
  notify: (message: string) => void, canInsert = true) {
  const insert = live && canInsert && !view.state.readOnly && !view.composing && token !== null;
  if (token !== null) {
    if (live) resolveUpload(view, token, insert ? markdown : null);
    else uploads.delete(token);
  }
  if (insert || !markdown) return;
  void desktop.copyText(markdown).then(
    () => notify(t('attachment.fileWasSavedYouSwitchedNotesSo')),
    () => notify(t('attachment.fileWasSavedLibraryYouSwitchedNotes')),
  );
}

export function finishImageUpload(
  view: EditorView, live: boolean, token: string | null, target: string | null, alt: string, notify: (message: string) => void,
  canInsert: boolean,
) {
  finishUpload(view, live, token, target ? imageMarkdown(target, alt) : null, notify, canInsert);
}

export interface UploadHandlers {
  /** `local` keeps the image in the library even when an image bed is set up. */
  saveImage(file: File, local: boolean): Promise<string | null>;
  saveFile(file: File): Promise<string | null>;
  /** Whether pasted images go to a remote image bed, and whether to ask first. */
  remote(): { remote: boolean; confirm: boolean };
  live(): boolean;
  canInsert(view: EditorView): boolean;
  notify(message: string): void;
}

/**
 * Saves pasted or dropped files one after another: images as images (asking first when they would
 * go to an image bed and the user wants to be asked), anything else as an attachment link.
 */
export async function uploadFiles(view: EditorView, files: File[], at: number | undefined, handlers: UploadHandlers) {
  const items = files.map(file => {
    const image = file.type.startsWith('image/');
    const name = file.name || (image ? '截图' : '附件');
    const alt = image ? name.replace(/\.[^.]+$/, '') || '截图' : name;
    return { file, image, alt, token: insertImageUploadPlaceholder(view, file.name ? alt : '', at, image) };
  });
  for (const item of items) {
    const { remote, confirm } = handlers.remote();
    let local = false;
    if (item.image && remote && confirm) {
      const choice = await askUpload(item.token);
      if (choice === 'cancel') { finishUpload(view, handlers.live(), item.token, null, handlers.notify); continue; }
      local = choice === 'local';
    }
    let cancelled = false;
    const toBed = item.image && remote && !local;
    showUploading(item.token, () => {
      cancelled = true;
      finishUpload(view, handlers.live(), item.token, null, handlers.notify);
      // The host sends the request in one go and cannot take it back once it has started.
      handlers.notify(toBed ? t('attachment.canceledImageMayAlreadyBeOnImage')
        : t('attachment.canceledFileMayAlreadyBeInLibrary'));
    });
    const target = await (item.image ? handlers.saveImage(item.file, local) : handlers.saveFile(item.file));
    if (cancelled) continue;
    finishUpload(view, handlers.live(), item.token,
      target ? item.image ? imageMarkdown(target, item.alt) : fileMarkdown(target, item.alt) : null,
      handlers.notify, handlers.canInsert(view));
  }
}
