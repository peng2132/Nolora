import '@fontsource-variable/geist';
import './motion.css';
import './code-math.css';
import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { enableMacTitlebarDrag, preventFileDropNavigation } from './desktop';

enableMacTitlebarDrag();
preventFileDropNavigation();

/**
 * Last line of defence: without it one exception during render leaves a blank window. Edits are
 * checkpointed as drafts every couple of seconds, so reloading recovers the note being written.
 */
class CrashScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(error, info.componentStack); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <div className="crash-screen" role="alert">
      <h1>界面遇到了问题</h1>
      <p>笔记文件没有受影响，最近的编辑已作为草稿保留。重新载入后可以从「恢复草稿」继续。</p>
      <pre>{error.message}</pre>
      <div>
        <button type="button" className="button primary" onClick={() => location.reload()}>重新载入</button>
        <button type="button" className="button" onClick={() => this.setState({ error: null })}>返回继续</button>
      </div>
    </div>;
  }
}

const root = createRoot(document.getElementById('root')!);

if (import.meta.env.DEV && new URLSearchParams(location.search).get('preview') === 'editor') {
  const DevEditor = lazy(() => import('./dev-editor'));
  root.render(<Suspense fallback={null}><DevEditor /></Suspense>);
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('preview')) {
  const DevPreview = lazy(() => import('./dev-preview'));
  root.render(
    <Suspense fallback={null}>
      <DevPreview />
    </Suspense>,
  );
} else {
  root.render(<CrashScreen><App /></CrashScreen>);
}
