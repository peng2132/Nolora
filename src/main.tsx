import '@fontsource-variable/geist';
import { createRoot } from 'react-dom/client';
import App from './App';
import { enableMacTitlebarDrag } from './desktop';

enableMacTitlebarDrag();
createRoot(document.getElementById('root')!).render(<App />);
