import type { CSSProperties, ReactNode } from 'react';
import { formatNumber, t } from './i18n';
import * as Popover from '@radix-ui/react-popover';
import { Type } from 'lucide-react';
import { IconButton } from './ui';
import type { useSettings } from './use-settings';
import { fontSizes, headingStyles, paragraphGaps } from './use-settings';

type Settings = ReturnType<typeof useSettings>;

const widths = () => [['compact', t('settings.widthCompact')], ['standard', t('settings.standard')], ['wide', t('settings.widthWide')]] as const;
const spacings = () => [['compact', t('settings.spacingCompact')], ['standard', t('settings.standard')], ['loose', t('settings.paragraphLoose')]] as const;
const families = () => [['system', t('settings.fontSystem')], ['serif', t('settings.fontSerif')], ['mono', t('settings.fontMono')]] as const;

export function SegmentedControl<T extends string>({ name, label, options, value, onChange }: {
  name: string; label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void;
}) {
  const index = Math.max(0, options.findIndex(([option]) => option === value));
  return (
    <div className="settings-options" role="radiogroup" aria-label={label}
      style={{ '--seg-index': index, '--seg-count': options.length } as CSSProperties}>
      {options.map(([option, text]) => (
        <label key={option}>
          <input type="radio" className="sr-only" name={name} checked={value === option} onChange={() => onChange(option)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

/** One switch on a settings row: the label on the leading side, the switch on the trailing side. */
export function ToggleRow({ label, checked, disabled, onChange }: {
  label: ReactNode; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <label className="mac-row mac-row-toggle">
      <span className="mac-row-label">{label}</span>
      <span className="settings-toggle">
        <input type="checkbox" role="switch" className="sr-only" checked={checked} disabled={disabled}
          onChange={event => onChange(event.target.checked)} />
        <span aria-hidden="true" />
      </span>
    </label>
  );
}

/**
 * How a note is set on the page: width, sizes, gaps and faces. One component for Settings → 编辑
 * and the Aa panel above the note, so the two never disagree. `name` keeps the radio groups apart
 * when both are on screen.
 */
export function StyleControls({ settings, name }: { settings: Settings; name: string }) {
  const rangePct = ((settings.fontSize - fontSizes.min) / (fontSizes.max - fontSizes.min)) * 100;
  return (
    <div className="style-controls">
      <div className="mac-group">
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.pageWidth')}</span>
          <SegmentedControl name={name + '-width'} label={t('settings.pageWidth')} options={widths()} value={settings.width} onChange={settings.setWidth} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.bodyFontSize')}</span>
          <div className="settings-range">
            <input type="range" min={fontSizes.min} max={fontSizes.max} step={0.5} value={settings.fontSize}
              style={{ '--range-pct': `${rangePct}%` } as CSSProperties}
              aria-label={t('settings.bodyFontSize')} aria-valuetext={t('settings.pixels', { count: settings.fontSize })}
              onChange={event => settings.setFontSize(Number(event.target.value))} />
            <output>{formatNumber(settings.fontSize)} px</output>
            {settings.fontSize !== fontSizes.initial && (
              <button type="button" className="text-button mac-reset-btn" onClick={() => settings.setFontSize(fontSizes.initial)}>{t('common.reset')}</button>
            )}
          </div>
        </div>
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.lineSpacing')}</span>
          <SegmentedControl name={name + '-line'} label={t('settings.lineSpacing')} options={spacings()} value={settings.lineHeight} onChange={settings.setLineHeight} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.paragraphSpacing')}</span>
          <SegmentedControl name={name + '-paragraph'} label={t('settings.paragraphSpacing')}
            options={Object.entries(paragraphGaps) as [keyof typeof paragraphGaps, string][]}
            value={settings.paragraph} onChange={settings.setParagraph} />
        </div>
      </div>
      <div className="mac-group">
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.headingFont')}</span>
          <SegmentedControl name={name + '-heading'} label={t('settings.headingFont')}
            options={[['sans', headingStyles.sans], ['serif', headingStyles.serif]] as const}
            value={settings.headingStyle} onChange={settings.setHeadingStyle} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">{t('settings.bodyFont')}</span>
          <SegmentedControl name={name + '-family'} label={t('settings.bodyFont')} options={families()} value={settings.fontFamily} onChange={settings.setFontFamily} />
        </div>
        <ToggleRow label={t('settings.autoSpacing')} checked={settings.autospace} onChange={settings.setAutospace} />
      </div>
    </div>
  );
}

/** The Aa button above the note: the same controls, a click away while writing. */
export function StyleButton({ settings }: { settings: Settings }) {
  return <Popover.Root>
    <Popover.Trigger asChild>
      <IconButton label={t('settings.pageStyle')} onMouseDown={event => event.preventDefault()}><Type /></IconButton>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="style-popover" align="end" sideOffset={8} collisionPadding={12}
        onCloseAutoFocus={event => event.preventDefault()}
        // Focus the current choice, not the first option, so arrow keys start from what is set.
        onOpenAutoFocus={event => {
          const checked = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('input:checked');
          if (!checked) return;
          event.preventDefault();
          checked.focus({ preventScroll: true });
        }}>
        <div className="style-popover-head"><strong>{t('settings.pageStyle')}</strong><small>{t('settings.appliesAllNotes')}</small></div>
        <StyleControls settings={settings} name="popover" />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
