import { useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { Editor } from './editor';
import { exampleSession } from './examples';
import { TagRow } from './tag-row';
import { TooltipProvider } from './ui';
import './styles.css';

/** Development only (`?preview=editor&text=…`): the live editor on a writable note, for checking typing by hand or by script. */
export default function DevEditor() {
  const text = new URLSearchParams(location.search).get('text') ?? '# \n\n';
  const [view, setView] = useState<EditorView | null>(null);
  const [source, setSource] = useState('');
  const tagRow = view && <TagRow view={() => view} tags={[]} known={[]} writable onOpenTag={() => {}} />;
  return <TooltipProvider>
    <div className="app-shell" style={{ display: 'block', height: '100vh' }}>
      <main className="work-area" style={{ height: '100%' }}>
        <div className="document-view">
          <Editor text={text} readOnly={false} visible focus source={false} session={exampleSession} path="测试.md"
            attach={setView} change={editor => setSource(editor.state.doc.toString())} onLink={() => {}} notify={() => {}}
            onBlockEditing={() => {}} save={() => Promise.resolve()} status="" catalog={() => null} tagRow={tagRow} />
        </div>
      </main>
      <pre id="dev-source" style={{ position: 'fixed', right: 8, bottom: 8, margin: 0, fontSize: 11, opacity: .7 }}>{JSON.stringify(source)}</pre>
    </div>
  </TooltipProvider>;
}
