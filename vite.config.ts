import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react(), {
    name: 'codemirror-background-parse-budget',
    apply: 'build',
    transform(code, id) {
      if (!id.endsWith('/@codemirror/language/dist/index.js')) return;
      // WKWebView can lack idle callbacks and input-pending detection. On large documents,
      // run shorter parse batches with a chance to process input and paint between them.
      const fallback = 'let requestIdle = (callback) => {';
      const pause = 'setTimeout(() => callback(), 500 /* Work.MaxPause */)';
      const schedule = 'requestIdle(this.work)';
      const budget = 'deadline.timeRemaining() - 5) : 1e9)';
      if (![fallback, pause, schedule, budget].every(part => code.includes(part))) {
        this.warn('Check the CodeMirror background parse budget after this dependency update.');
        return;
      }
      const largeDocument = 'state.doc.length > 131072';
      return code
        .replace(fallback, 'let requestIdle = (callback, largeDocument) => {')
        .replace(pause, 'setTimeout(() => callback(), largeDocument ? 8 : 500)')
        .replace(schedule, `requestIdle(this.work, ${largeDocument})`)
        .replace(budget, `deadline.timeRemaining() - 5) : (${largeDocument} && !deadline && !isInputPending ? 8 : 1e9))`);
    },
  }],
  clearScreen: false,
  // The website under web/ has its own Vite project and dependencies.
  optimizeDeps: { entries: ['index.html'] },
  server: { port: 1420, strictPort: true },
  build: {
    target: ['es2022', 'safari16'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/node_modules/katex/')) return 'katex';
          if (id.includes('/node_modules/highlight.js/')) return 'hljs';
          if (id.includes('@codemirror') || id.includes('@lezer')) return 'codemirror';
          if (id.includes('@radix-ui')) return 'radix';
          if (id.includes('lucide-react')) return 'lucide';
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) return 'react-vendor';
        },
      },
    },
  },
});

