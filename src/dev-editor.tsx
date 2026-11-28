import { useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { Editor } from './editor';
import { glideTo } from './editor-glide';
import { exampleSession } from './examples';
import { TagRow } from './tag-row';
import { TooltipProvider } from './ui';
import './styles.css';

/** Development only (`?preview=editor&text=…`): the live editor on a writable note, for checking typing by hand or by script. */
export default function DevEditor() {
  const params = new URLSearchParams(location.search);
  // `long=N` appends N sections, for checking scrolling and typing in a big note.
  const text = (params.get('text') ?? '# \n\n') + Array.from({ length: Number(params.get('long') ?? 0) }, (_, i) =>
    `\n## 第 ${i + 1} 节\n\n${'这是一段用来测试滚动和输入流畅度的正文，包含一些 **加粗**、\`代码\` 和 [链接](https://example.com)。'.repeat(4)}\n`).join('');
  const [view, setView] = useState<EditorView | null>(null);
  const [source, setSource] = useState('');
  const tagRow = view && <TagRow view={() => view} tags={[]} known={[]} writable onOpenTag={() => {}} />;
  return <TooltipProvider>
    <div className="app-shell" style={{ display: 'block', height: '100vh' }}>
      <main className="work-area" style={{ height: '100%' }}>
        <div className="document-view">
          <Editor text={text} readOnly={false} visible focus source={false} session={exampleSession} path="测试.md"
            attach={editor => { setView(editor); (window as unknown as { __nolora?: unknown }).__nolora = { glideTo, view: editor }; }} change={editor => { if (editor.state.doc.length < 5000) setSource(editor.state.doc.toString()); }} onLink={() => {}} notify={() => {}}
            onBlockEditing={() => {}} save={() => Promise.resolve()} status="" catalog={() => null} tagRow={tagRow} />
        </div>
      </main>
      <pre id="dev-source" style={{ position: 'fixed', right: 8, bottom: 8, margin: 0, fontSize: 11, opacity: .7 }}>{JSON.stringify(source)}</pre>
    </div>
  </TooltipProvider>;
}
