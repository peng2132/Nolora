import '@fontsource-variable/geist';
import './motion.css';
import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { enableMacTitlebarDrag } from './desktop';

enableMacTitlebarDrag();

const root = createRoot(document.getElementById('root')!);

if (import.meta.env.DEV && new URLSearchParams(location.search).has('preview')) {
  const DevPreview = lazy(() => import('./dev-preview'));
  root.render(
    <Suspense fallback={null}>
      <DevPreview />
    </Suspense>,
  );
} else {
  root.render(<App />);
}
