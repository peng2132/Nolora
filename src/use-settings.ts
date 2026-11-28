import { useEffect, useLayoutEffect, useState } from 'react';
import { hydrateImageBedSecrets, loadImageBedConfig, saveImageBedConfig, type ImageBedConfig } from './image-bed';
import type { Theme } from './types';

const themeModes: readonly Theme[] = ['light', 'dark', 'system'];
const documentWidths = ['compact', 'standard', 'wide'] as const;
export const fontSizes = { min: 13, max: 22, initial: 15.5 } as const;
export const lineHeights = { compact: 1.65, standard: 1.9, loose: 2.15 } as const;
export const fontFamilies = {
  system: 'inherit',
  serif: 'var(--serif)',
  mono: 'var(--mono), "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", monospace',
} as const;
type LineHeight = keyof typeof lineHeights;
type FontFamily = keyof typeof fontFamilies;

function stored<T extends string>(key: string, allowed: Record<T, unknown>, fallback: T): T {
  const saved = localStorage.getItem(key);
  return saved && Object.hasOwn(allowed, saved) ? saved as T : fallback;
}

/** Lightweight settings hook kept separate from SettingsDialog so initial bundle skips heavy modal UI. */
export function useSettings() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('nolora.theme') as Theme | null;
    return saved && themeModes.includes(saved) ? saved : 'system';
  });
  const [width, setWidth] = useState<(typeof documentWidths)[number]>(() => {
    const saved = localStorage.getItem('nolora.document-width') as (typeof documentWidths)[number] | null;
    return saved && documentWidths.includes(saved) ? saved : 'standard';
  });
  const [showFormatBar, setShowFormatBar] = useState(() => localStorage.getItem('nolora.format-bar') !== 'hidden');
  const [imageBed, setImageBed] = useState<ImageBedConfig>(() => loadImageBedConfig());
  const [fontSize, setFontSize] = useState(() => {
    const saved = Number(localStorage.getItem('nolora.font-size'));
    return saved >= fontSizes.min && saved <= fontSizes.max ? saved : fontSizes.initial;
  });
  const [lineHeight, setLineHeight] = useState<LineHeight>(() => stored('nolora.line-height', lineHeights, 'standard'));
  const [fontFamily, setFontFamily] = useState<FontFamily>(() => stored('nolora.font-family', fontFamilies, 'system'));
  // Paths inside the library; the same names are used in every library.
  const [dailyFolder, setDailyFolder] = useState(() => localStorage.getItem('nolora.daily-folder') ?? '日记');
  const [templateFolder, setTemplateFolder] = useState(() => localStorage.getItem('nolora.template-folder') ?? '模板');
  const [dailyTemplate, setDailyTemplate] = useState(() => localStorage.getItem('nolora.daily-template') ?? '');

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

  useLayoutEffect(() => localStorage.removeItem('nolora.palette'), []);
  useLayoutEffect(() => {
    document.documentElement.dataset.documentWidth = width;
    localStorage.setItem('nolora.document-width', width);
  }, [width]);
  useEffect(() => {
    localStorage.setItem('nolora.format-bar', showFormatBar ? 'shown' : 'hidden');
  }, [showFormatBar]);
  // On the root, so the editor and the reading view both follow (styles.css reads these).
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--editor-font-size', fontSize + 'px');
    root.setProperty('--editor-line-height', String(lineHeights[lineHeight]));
    root.setProperty('--editor-font', fontFamilies[fontFamily]);
    localStorage.setItem('nolora.font-size', String(fontSize));
    localStorage.setItem('nolora.line-height', lineHeight);
    localStorage.setItem('nolora.font-family', fontFamily);
  }, [fontSize, lineHeight, fontFamily]);
  // Image-bed secrets live in the OS keychain and arrive after the first render.
  useEffect(() => { void hydrateImageBedSecrets().then(setImageBed).catch(() => {}); }, []);
  useEffect(() => {
    saveImageBedConfig(imageBed);
  }, [imageBed]);

  useEffect(() => {
    localStorage.setItem('nolora.daily-folder', dailyFolder);
    localStorage.setItem('nolora.template-folder', templateFolder);
    localStorage.setItem('nolora.daily-template', dailyTemplate);
  }, [dailyFolder, templateFolder, dailyTemplate]);

  return { theme, setTheme, width, setWidth, showFormatBar, setShowFormatBar, imageBed, setImageBed,
    fontSize, setFontSize, lineHeight, setLineHeight, fontFamily, setFontFamily,
    dailyFolder, setDailyFolder, templateFolder, setTemplateFolder, dailyTemplate, setDailyTemplate };
}
