import { useEffect, useLayoutEffect, useState } from 'react';
import { loadImageBedConfig, saveImageBedConfig, type ImageBedConfig } from './image-bed';
import type { Theme } from './types';

const themeModes: readonly Theme[] = ['light', 'dark', 'system'];
const documentWidths = ['compact', 'standard', 'wide'] as const;

/** Lightweight settings hook kept separate from SettingsDialog so initial bundle skips heavy modal UI. */
export function useSettings() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('nolora.theme') as Theme | null;
    return saved && themeModes.includes(saved) ? saved : 'light';
  });
  const [width, setWidth] = useState<(typeof documentWidths)[number]>(() => {
    const saved = localStorage.getItem('nolora.document-width') as (typeof documentWidths)[number] | null;
    return saved && documentWidths.includes(saved) ? saved : 'standard';
  });
  const [showFormatBar, setShowFormatBar] = useState(() => localStorage.getItem('nolora.format-bar') !== 'hidden');
  const [imageBed, setImageBed] = useState<ImageBedConfig>(() => loadImageBedConfig());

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
  useEffect(() => {
    saveImageBedConfig(imageBed);
  }, [imageBed]);

  return { theme, setTheme, width, setWidth, showFormatBar, setShowFormatBar, imageBed, setImageBed };
}
