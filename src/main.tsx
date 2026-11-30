import './motion.css';
import './code-math.css';
import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { desktop, enableMacTitlebarDrag, native, preventFileDropNavigation } from './desktop';
import { applyLocale, isLocale, loadLocale, matchLocale, selectedLocale, t } from './i18n';
import { prefersReducedMotion } from './motion';

enableMacTitlebarDrag();
preventFileDropNavigation();

/**
 * Whether to play the intro: once, on the first launch after installing. An installation from before
 * the intro existed has already saved a theme, so it counts as launched. Reduced motion goes straight
 * to the app. In development, `?intro` replays it.
 */
function firstLaunch() {
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('intro')) return true;
  if (!native) return false;
  try {
    const launched = localStorage.getItem('nolora.intro') !== null || localStorage.getItem('nolora.theme') !== null;
    localStorage.setItem('nolora.intro', 'seen');
    return !launched && !prefersReducedMotion();
  } catch { return false; }
}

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
      <h1>{t('crash.title')}</h1>
      <p>{t('crash.description')}</p>
      <pre>{error.message}</pre>
      <div>
        <button type="button" className="button primary" onClick={() => location.reload()}>{t('crash.reload')}</button>
        <button type="button" className="button" onClick={() => this.setState({ error: null })}>{t('crash.goBack')}</button>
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
  void start();
}

async function start() {
  // The stage colour covers the window from the first frame (styles.css), while the intro itself loads beside the locale.
  const intro = firstLaunch() ? import('./intro').catch(error => { console.error(error); }) : undefined;
  if (intro) document.documentElement.dataset.intro = 'wait';
  const preferred = native ? await desktop.appLocale().catch(() => undefined) : selectedLocale();
  let locale = isLocale(preferred) ? preferred : matchLocale(navigator.languages);
  try { await loadLocale(locale); }
  catch (error) { console.error(error); locale = 'zh-CN'; }
  applyLocale(locale);
  const play = (await intro)?.playIntro;
  if (play) play();
  else delete document.documentElement.dataset.intro;
  root.render(<CrashScreen><App /></CrashScreen>);
}
