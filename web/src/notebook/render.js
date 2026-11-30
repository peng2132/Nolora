import { Marked } from 'marked';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import hljs from 'highlight.js/lib/core';
import rust from 'highlight.js/lib/languages/rust';
import typescript from 'highlight.js/lib/languages/typescript';
import json from 'highlight.js/lib/languages/json';
import { renderBlock } from './blocks.js';

/*
 * Nolora's reading view for the sample notes: GitHub Markdown plus [[links]], #tags, $math$,
 * highlighted code, front-matter tags and nolora-block fences.
 */

hljs.registerLanguage('rust', rust);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('json', json);

const esc = text => String(text ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const tex = (source, displayMode) => katex.renderToString(source, { displayMode, throwOnError: false, output: 'html' });

function createMarked(lang) {
  const marked = new Marked({ gfm: true });
  marked.use({
    extensions: [
      {
        name: 'mathBlock', level: 'block',
        start: src => src.match(/^\$\$/m)?.index,
        tokenizer(src) {
          const match = /^\$\$\s*\n?([\s\S]+?)\n?\s*\$\$(?:\n|$)/.exec(src);
          if (match) return { type: 'mathBlock', raw: match[0], text: match[1].trim() };
        },
        renderer: token => `<div class="nb-math">${tex(token.text, true)}</div>`,
      },
      {
        name: 'mathInline', level: 'inline',
        start: src => src.indexOf('$') >= 0 ? src.indexOf('$') : undefined,
        tokenizer(src) {
          const match = /^\$(?!\$)((?:\\.|[^$\\\n])+?)\$/.exec(src);
          if (match) return { type: 'mathInline', raw: match[0], text: match[1] };
        },
        renderer: token => tex(token.text, false),
      },
      {
        name: 'wikilink', level: 'inline',
        start: src => src.indexOf('[[') >= 0 ? src.indexOf('[[') : undefined,
        tokenizer(src) {
          const match = /^\[\[([^\]\n]+?)\]\]/.exec(src);
          if (match) return { type: 'wikilink', raw: match[0], target: match[1] };
        },
        renderer(token) {
          const [target, label] = token.target.split('|');
          return `<a class="nb-wikilink" href="#" data-link="${esc(target)}">${esc(label || target)}</a>`;
        },
      },
      {
        name: 'tag', level: 'inline',
        start(src) {
          const match = src.match(/(?:^|\s)#[^\s#]/);
          return match ? match.index + (match[0].length - 2) : undefined;
        },
        tokenizer(src) {
          const match = /^#([^\s#.,;:!?，。；：！？、()（）[\]]+)/.exec(src);
          if (match) return { type: 'tag', raw: match[0], tag: match[1] };
        },
        renderer: token => `<a class="nb-tagchip" href="#" data-tag="${esc(token.tag)}">#${esc(token.tag)}</a>`,
      },
    ],
    renderer: {
      code({ text, lang: language }) {
        if (language === 'nolora-block') {
          try { return renderBlock(JSON.parse(text), lang); } catch { /* fall through to a plain fence */ }
        }
        const known = language && hljs.getLanguage(language);
        const body = known ? hljs.highlight(text, { language }).value : esc(text);
        return `<figure class="nb-code"><figcaption>${esc(language || 'text')}</figcaption><pre><code class="hljs">${body}</code></pre></figure>`;
      },
      checkbox({ checked }) {
        return `<span class="nb-check${checked ? ' is-done' : ''}" role="img" aria-label="${checked ? 'done' : 'open'}"></span>`;
      },
    },
  });
  return marked;
}

const instances = {};
const frontMatter = /^---\n([\s\S]*?)\n---\n*/;

/** Renders a note to HTML; tags from front matter appear under the title, as in the app. */
export function renderNote(source, lang) {
  const marked = (instances[lang] ??= createMarked(lang));
  let body = source;
  let tags = [];
  const match = frontMatter.exec(source);
  if (match) {
    body = source.slice(match[0].length);
    const line = match[1].match(/^tags:\s*\[(.*)\]\s*$/m);
    if (line) tags = line[1].split(',').map(tag => tag.trim()).filter(Boolean);
  }
  let html = marked.parse(body);
  if (tags.length) {
    const row = `<p class="nb-tagrow">${tags.map(tag => `<a class="nb-tagchip" href="#" data-tag="${esc(tag)}">#${esc(tag)}</a>`).join('')}</p>`;
    html = html.includes('</h1>') ? html.replace('</h1>', `</h1>${row}`) : row + html;
  }
  return html;
}

/** Plain-text length for the status bar. */
export function countWords(source) {
  const text = source.replace(frontMatter, '').replace(/```nolora-block[\s\S]*?```/g, '').replace(/[#*>`$[\]|_~\\{}-]/g, ' ');
  // CJK text counts characters (kana included); everything else counts words.
  const cjk = /[぀-ヿ一-鿿]/g;
  const chars = (text.match(cjk) || []).length;
  const words = (text.replace(cjk, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) || []).length;
  return chars + words;
}

/** Light highlighting for the source view, so the file reads like it does in an editor. */
export function renderSource(source) {
  let inFence = false;
  return source.split('\n').map(line => {
    const text = esc(line);
    if (/^```/.test(line)) {
      inFence = !inFence;
      return `<span class="src-fence">${text}</span>`;
    }
    if (inFence) return `<span class="src-code">${text}</span>`;
    if (/^#{1,6}\s/.test(line)) return `<span class="src-heading">${text}</span>`;
    if (/^---$/.test(line) || /^tags:/.test(line)) return `<span class="src-meta">${text}</span>`;
    if (/^>/.test(line)) return `<span class="src-quote">${text}</span>`;
    return text
      .replace(/\[\[([^\]]+)\]\]/g, '<span class="src-link">[[$1]]</span>')
      .replace(/(\$[^$]+\$)/g, '<span class="src-math">$1</span>')
      .replace(/^(\s*[-*] \[[ x]\]|\s*[-*]|\s*\d+\.)/, '<span class="src-mark">$1</span>');
  }).join('\n');
}
