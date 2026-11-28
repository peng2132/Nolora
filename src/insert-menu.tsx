import { Fragment, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { EditorView } from '@codemirror/view';
import * as Popover from '@radix-ui/react-popover';
import * as Toolbar from '@radix-ui/react-toolbar';
import { Plus, Search } from 'lucide-react';
import { insertAtCursor, insertCommands, opensWorkspace, rankCommands, type InsertCommand } from './slash-menu';
import { IconButton } from './ui';

export function InsertMenu({ view, disabled, notify }: {
  view(): EditorView | null;
  disabled: boolean;
  notify(message: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const enteringWorkspace = useRef(false);
  const id = useId();
  // Ranked by how well they match once something is typed; group headings only make sense in menu order.
  const options = rankCommands(insertCommands, query);
  const grouped = !query.trim();

  function choose(command: InsertCommand) {
    const editor = view();
    if (!editor || !insertAtCursor(editor, command)) {
      notify('把光标放到正文里再插入');
      return;
    }
    enteringWorkspace.current = opensWorkspace(command);
    setOpen(false);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !options.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(options[selected]);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = (selected + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    setSelected(next);
    list.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' });
  }

  return <Popover.Root open={open} onOpenChange={next => {
    if (next) {
      setQuery('');
      setSelected(0);
      enteringWorkspace.current = false;
    }
    setOpen(next);
  }}>
    <Toolbar.Button asChild disabled={disabled}>
      <Popover.Trigger asChild>
        <IconButton label="插入块"><Plus /></IconButton>
      </Popover.Trigger>
    </Toolbar.Button>
    <Popover.Portal>
      <Popover.Content className="insert-menu" aria-label="插入块" sideOffset={6} align="start" collisionPadding={10}
        onOpenAutoFocus={event => { event.preventDefault(); search.current?.focus(); }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (!enteringWorkspace.current) view()?.focus();
        }}>
        <label className="insert-menu-search"><Search size={16} />
          <input ref={search} type="text" role="combobox" aria-label="搜索插入项" placeholder="搜索插入项"
            autoComplete="off" aria-expanded="true" aria-controls={id} aria-activedescendant={options.length ? id+'-'+selected : undefined}
            value={query} onChange={event => { setQuery(event.target.value); setSelected(0); }} onKeyDown={navigate} />
        </label>
        <div id={id} className="insert-menu-options" role="listbox" aria-label="插入项" ref={list}>
          {options.map((command, i) => <Fragment key={command.detail}>
            {grouped && command.section !== options[i-1]?.section && <div className="insert-menu-group" role="presentation">{command.section.name}</div>}
            <div role="option" id={id+'-'+i} aria-selected={selected === i}
              onMouseDown={event => event.preventDefault()} onPointerEnter={() => setSelected(i)} onClick={() => choose(command)}>
              <span className="slash-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: command.icon }} />
              <span className="slash-item-text">
                <span>{command.label}</span>
                {command.subtitle && <span className="slash-item-sub">{command.subtitle}</span>}
              </span><kbd>{command.detail}</kbd>
            </div>
          </Fragment>)}
          {!options.length && <p className="insert-menu-empty">没有匹配的插入项</p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
