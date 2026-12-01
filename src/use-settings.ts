import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { desktop, native, windowsNative } from './desktop';
import { applyLocale, loadLocale, t, type Locale } from './i18n';
import { useLocale } from './i18n/use-locale';
import { prefersReducedMotion } from './motion';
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
export const headingStyles = { get sans() { return t('settings.headingSans'); }, get serif() { return t('settings.headingSerif'); } } as const;
export const paragraphGaps = { get normal() { return t('settings.paragraphNormal'); }, get loose() { return t('settings.paragraphLoose'); } } as const;
type LineHeight = keyof typeof lineHeights;
type FontFamily = keyof typeof fontFamilies;

function stored<T extends string>(key: string, allowed: Record<T, unknown>, fallback: T): T {
  const saved = localStorage.getItem(key);
  return saved && Object.hasOwn(allowed, saved) ? saved as T : fallback;
}

/** Lightweight settings hook kept separate from SettingsDialog so initial bundle skips heavy modal UI. */
export function useSettings() {
  const locale = useLocale();
  const localeRequest = useRef(0);
  async function setLocale(next: Locale) {
    const request = ++localeRequest.current;
    await loadLocale(next);
    if (request !== localeRequest.current) return;
    if (native) await desktop.setLocale(next);
    if (request === localeRequest.current) applyLocale(next, !native);
  }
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
  const [headingStyle, setHeadingStyle] = useState<keyof typeof headingStyles>(() => stored('nolora.heading-style', headingStyles, 'sans'));
  const [paragraph, setParagraph] = useState<keyof typeof paragraphGaps>(() => stored('nolora.paragraph', paragraphGaps, 'normal'));
  const [autospace, setAutospace] = useState(() => localStorage.getItem('nolora.autospace') !== 'off');
  // Paths inside the library; the same names are used in every library.
  const [dailyFolder, setDailyFolder] = useState(() => localStorage.getItem('nolora.daily-folder') ?? '日记');
  const [templateFolder, setTemplateFolder] = useState(() => localStorage.getItem('nolora.template-folder') ?? '模板');
  const [dailyTemplate, setDailyTemplate] = useState(() => localStorage.getItem('nolora.daily-template') ?? '');

  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const contrast = windowsNative ? matchMedia('(forced-colors: active)') : null;
    function apply() {
      const root = document.documentElement;
      const next = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
      if (contrast) void desktop.setWindowTheme(theme, contrast.matches ? null : next);
      if (root.dataset.theme === next) return;
      // A whole window turning from light to dark in one frame is a flash; cross-fade it instead.
      // The first paint sets the theme directly, and reduced motion keeps the instant switch.
      // The native window material behind a Mac window switches at once; fading only the page over it would
      // show the two out of step, so there both change together.
      const fade = root.dataset.theme && !prefersReducedMotion() && !root.classList.contains('mac-native-root')
        && (document as Document & { startViewTransition?: (update: () => void) => unknown }).startViewTransition;
      if (fade) fade.call(document, () => { root.dataset.theme = next; });
      else root.dataset.theme = next;
    }
    apply();
    localStorage.setItem('nolora.theme', theme);
    if (!contrast) void desktop.setWindowTheme(theme);
    if (theme === 'system') media.addEventListener('change', apply);
    contrast?.addEventListener('change', apply);
    return () => {
      media.removeEventListener('change', apply);
      contrast?.removeEventListener('change', apply);
    };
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
  useLayoutEffect(() => {
    const root = document.documentElement.dataset;
    root.headingStyle = headingStyle;
    root.paragraph = paragraph;
    root.autospace = autospace ? 'on' : 'off';
    localStorage.setItem('nolora.heading-style', headingStyle);
    localStorage.setItem('nolora.paragraph', paragraph);
    localStorage.setItem('nolora.autospace', autospace ? 'on' : 'off');
  }, [headingStyle, paragraph, autospace]);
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

  return { locale, setLocale, theme, setTheme, width, setWidth, showFormatBar, setShowFormatBar, imageBed, setImageBed,
    fontSize, setFontSize, lineHeight, setLineHeight, fontFamily, setFontFamily,
    headingStyle, setHeadingStyle, paragraph, setParagraph, autospace, setAutospace,
    dailyFolder, setDailyFolder, templateFolder, setTemplateFolder, dailyTemplate, setDailyTemplate };
}
