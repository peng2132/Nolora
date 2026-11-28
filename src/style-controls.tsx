import type { CSSProperties } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Type } from 'lucide-react';
import { IconButton } from './ui';
import type { useSettings } from './use-settings';
import { fontSizes, headingStyles, paragraphGaps } from './use-settings';

type Settings = ReturnType<typeof useSettings>;

const widths = [['compact', '窄'], ['standard', '标准'], ['wide', '宽']] as const;
const spacings = [['compact', '紧凑'], ['standard', '标准'], ['loose', '宽松']] as const;
const families = [['system', '系统'], ['serif', '衬线'], ['mono', '等宽']] as const;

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
          <span className="mac-row-label">页面宽度</span>
          <SegmentedControl name={name + '-width'} label="页面宽度" options={widths} value={settings.width} onChange={settings.setWidth} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">正文字号</span>
          <div className="settings-range">
            <input type="range" min={fontSizes.min} max={fontSizes.max} step={0.5} value={settings.fontSize}
              style={{ '--range-pct': `${rangePct}%` } as CSSProperties}
              aria-label="正文字号" aria-valuetext={settings.fontSize + ' 像素'}
              onChange={event => settings.setFontSize(Number(event.target.value))} />
            <output>{settings.fontSize} px</output>
            {settings.fontSize !== fontSizes.initial && (
              <button type="button" className="text-button mac-reset-btn" onClick={() => settings.setFontSize(fontSizes.initial)}>重置</button>
            )}
          </div>
        </div>
        <div className="mac-row">
          <span className="mac-row-label">行距</span>
          <SegmentedControl name={name + '-line'} label="行距" options={spacings} value={settings.lineHeight} onChange={settings.setLineHeight} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">段间距</span>
          <SegmentedControl name={name + '-paragraph'} label="段间距"
            options={Object.entries(paragraphGaps) as [keyof typeof paragraphGaps, string][]}
            value={settings.paragraph} onChange={settings.setParagraph} />
        </div>
      </div>
      <div className="mac-group">
        <div className="mac-row">
          <span className="mac-row-label">标题字体</span>
          <SegmentedControl name={name + '-heading'} label="标题字体"
            options={[['sans', headingStyles.sans], ['serif', headingStyles.serif]] as const}
            value={settings.headingStyle} onChange={settings.setHeadingStyle} />
        </div>
        <div className="mac-row">
          <span className="mac-row-label">正文字体</span>
          <SegmentedControl name={name + '-family'} label="正文字体" options={families} value={settings.fontFamily} onChange={settings.setFontFamily} />
        </div>
        <label className="mac-row mac-row-toggle">
          <span className="mac-row-label">中英文自动留空</span>
          <span className="settings-toggle">
            <input type="checkbox" role="switch" className="sr-only" checked={settings.autospace}
              onChange={event => settings.setAutospace(event.target.checked)} />
            <span aria-hidden="true" />
          </span>
        </label>
      </div>
    </div>
  );
}

/** The Aa button above the note: the same controls, a click away while writing. */
export function StyleButton({ settings }: { settings: Settings }) {
  return <Popover.Root>
    <Popover.Trigger asChild>
      <IconButton label="页面样式" onMouseDown={event => event.preventDefault()}><Type /></IconButton>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="style-popover" align="end" sideOffset={8} collisionPadding={12}
        onCloseAutoFocus={event => event.preventDefault()}>
        <div className="style-popover-head"><strong>页面样式</strong><small>对所有笔记生效</small></div>
        <StyleControls settings={settings} name="popover" />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
