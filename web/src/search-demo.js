/*
 * A working ⌘K palette over the sample vault. It types the locale's demo query by itself the first
 * time it comes into view; any key the visitor presses takes over. Each keystroke feeds the black hole.
 */
const escape = text => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function highlight(text, query) {
  if (!query) return escape(text);
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let out = '', from = 0, at;
  while ((at = lower.indexOf(q, from)) !== -1) {
    out += escape(text.slice(from, at)) + '<mark>' + escape(text.slice(at, at + q.length)) + '</mark>';
    from = at + q.length;
  }
  return out + escape(text.slice(from));
}

export function initSearchDemo({ root, input, list, i18n, onType }) {
  let scope = 'all';
  let touched = false;
  let autoplayed = false;
  let typing = 0;

  function search(query) {
    const q = query.trim().toLowerCase();
    const rows = [];
    i18n.locale.notes.forEach((note, index) => {
      const inTitle = note.title.toLowerCase().includes(q);
      const inTags = note.tags.some(tag => tag.toLowerCase().includes(q));
      const inBody = note.text.toLowerCase().includes(q);
      const hit = !q || (scope === 'all' && (inTitle || inTags || inBody)) ||
        (scope === 'title' && inTitle) || (scope === 'tags' && inTags) || (scope === 'body' && inBody);
      if (hit) rows.push({ note, index, rank: inTitle ? 0 : inTags ? 1 : 2 });
    });
    if (q) rows.sort((a, b) => a.rank - b.rank || a.index - b.index);
    return rows.slice(0, 4);
  }

  function render() {
    const query = input.value;
    const rows = search(query);
    const q = query.trim();
    if (!rows.length) {
      list.innerHTML = `<li class="r-empty">${escape(i18n.locale.ui.searchEmpty)}</li>`;
      return;
    }
    list.innerHTML = rows.map(({ note }, i) => {
      const tags = note.tags.map(t => '#' + t).join('  ');
      const snippet = scope === 'tags' ? highlight(tags, q) : highlight(note.text, q);
      return `<li style="--i:${i}"><span class="r-title">${highlight(note.title, q)}</span>` +
        `<span class="r-path">${escape(note.path.split('/').slice(0, -1).join('/') || '/')}</span>` +
        `<span class="r-snip">${snippet}</span></li>`;
    }).join('');
  }

  input.addEventListener('input', () => { touched = true; typing++; onType(); render(); });
  input.addEventListener('focus', () => { touched = true; typing++; });
  root.querySelectorAll('.scope').forEach(button => {
    button.addEventListener('click', () => {
      scope = button.dataset.scope;
      root.querySelectorAll('.scope').forEach(b => b.classList.toggle('is-on', b === button));
      onType();
      render();
    });
  });

  async function autoplay() {
    if (autoplayed || touched) return;
    autoplayed = true;
    const id = ++typing;
    const query = i18n.locale.ui.searchDemo;
    input.value = '';
    render();
    await new Promise(r => setTimeout(r, 700));
    for (const ch of query) {
      if (id !== typing) return;
      input.value += ch;
      onType();
      render();
      await new Promise(r => setTimeout(r, 220 + Math.random() * 160));
    }
  }

  new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) autoplay();
  }, { threshold: 0.6 }).observe(root);

  i18n.onChange((_, locale) => {
    typing++;
    if (!touched && autoplayed) input.value = locale.ui.searchDemo;
    render();
  });
  render();
}
