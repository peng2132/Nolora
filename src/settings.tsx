import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check, Code, FilePlus2, Hash, Keyboard, Monitor, Moon, Palette as PaletteIcon, PencilLine, Search, Sun,
} from 'lucide-react';
import { modifier } from './desktop';
import type { Theme } from './types';
import { Modal } from './ui';

const palettes = [
  ['forest', '松林'], ['graphite', '石墨'], ['ocean', '海湾'],
  ['sand', '暖砂'], ['iris', '鸢尾'], ['rosewood', '玫瑰木'],
] as const;
const widths = [['compact', '窄版'], ['standard', '标准'], ['wide', '宽版']] as const;
const modes = [['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor]] as const;
const sections = [['appearance', '外观', PaletteIcon], ['editor', '编辑', PencilLine], ['shortcuts', '快捷键', Keyboard]] as const;
const shortcuts = [
  ['搜索笔记', 'K', Search], ['搜索正文', '⇧ F', Hash], ['新建笔记', 'N', FilePlus2], ['保存笔记', 'S', Check],
  ['切换 Markdown 源码', 'E', Code], ['打开设置', ',', PaletteIcon],
] as const;

export function useSettings() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('nolora.theme');
    return modes.find(([mode]) => mode === saved)?.[0] ?? 'light';
  });
  const [palette, setPalette] = useState(() => {
    const saved = localStorage.getItem('nolora.palette');
    return palettes.find(([value]) => value === saved)?.[0] ?? 'forest';
  });
  const [width, setWidth] = useState(() => {
    const saved = localStorage.getItem('nolora.document-width');
    return widths.find(([value]) => value === saved)?.[0] ?? 'standard';
  });
  const [showFormatBar, setShowFormatBar] = useState(() => localStorage.getItem('nolora.format-bar') !== 'hidden');

  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    function apply() {
      document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    }
    apply();
    localStorage.setItem('nolora.theme', theme);
    if (theme === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
  }, [theme]);
  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    localStorage.setItem('nolora.palette', palette);
  }, [palette]);
  useLayoutEffect(() => {
    document.documentElement.dataset.documentWidth = width;
    localStorage.setItem('nolora.document-width', width);
  }, [width]);
  useEffect(() => {
    localStorage.setItem('nolora.format-bar', showFormatBar ? 'shown' : 'hidden');
  }, [showFormatBar]);

  return { theme, setTheme, palette, setPalette, width, setWidth, showFormatBar, setShowFormatBar };
}

export function SettingsDialog({ open, onOpenChange, settings }: {
  open: boolean; onOpenChange: (open: boolean) => void; settings: ReturnType<typeof useSettings>;
}) {
  const [section, setSection] = useState<(typeof sections)[number][0]>('appearance');
  const selectedSection = useRef<HTMLButtonElement>(null);
  return <Modal open={open} onOpenChange={onOpenChange} title="设置" className="settings-modal" onOpenAutoFocus={event => {
    if (!selectedSection.current) return;
    event.preventDefault();
    selectedSection.current.focus();
  }}>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">
        {sections.map(([id, label, Icon]) => <button type="button" key={id} ref={section === id ? selectedSection : undefined}
          aria-pressed={section === id} aria-controls="settings-content" onClick={() => setSection(id)}><Icon />{label}</button>)}
      </nav>
      <div id="settings-content" className="settings-content">
        {section === 'appearance' && <>
          <fieldset>
            <legend>显示模式</legend>
            <div className="settings-options">
              {modes.map(([value, label, Icon]) => <label key={value}>
                <input type="radio" className="sr-only" name="appearance" checked={settings.theme === value}
                  onChange={() => settings.setTheme(value)} />
                <span><Icon />{label}</span>
              </label>)}
            </div>
          </fieldset>
          <fieldset>
            <legend>配色</legend>
            <div className="theme-grid">
              {palettes.map(([value, label]) => <label key={value} className="theme-choice">
                <input type="radio" className="sr-only" name="palette" checked={settings.palette === value}
                  onChange={() => settings.setPalette(value)} />
                <span className="theme-card">
                  <span className="theme-preview" data-palette={value} aria-hidden="true"><span /><span /><span /></span>
                  <span className="theme-label">{label}{settings.palette === value && <Check />}</span>
                </span>
              </label>)}
            </div>
          </fieldset>
        </>}
        {section === 'editor' && <>
          <label className="settings-toggle">
            显示格式栏
            <input type="checkbox" role="switch" className="sr-only" checked={settings.showFormatBar}
              onChange={event => settings.setShowFormatBar(event.target.checked)} />
            <span aria-hidden="true" />
          </label>
          <fieldset>
            <legend>正文宽度</legend>
            <div className="settings-options">
              {widths.map(([value, label]) => <label key={value}>
                <input type="radio" className="sr-only" name="document-width" checked={settings.width === value}
                  onChange={() => settings.setWidth(value)} />
                <span>{label}</span>
              </label>)}
            </div>
          </fieldset>
        </>}
        {section === 'shortcuts' && <dl className="settings-shortcuts">
          {shortcuts.map(([label, key, Icon]) => <div key={key}>
            <dt><Icon />{label}</dt>
            <dd><kbd>{modifier} {key}</kbd></dd>
          </div>)}
        </dl>}
      </div>
    </div>
  </Modal>;
}
