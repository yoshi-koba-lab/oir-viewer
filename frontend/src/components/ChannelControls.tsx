import type { ReactNode } from 'react';
import { LUTS } from '../utils/colormap';
import { EditableNumber } from './EditableNumber';

interface Props {
  /** 0-based position; the first nine are also switched with the keys 1–9. */
  index: number;
  name: string;
  /** Small note behind the name, e.g. for a transmitted-light channel. */
  note?: string;
  channel: { visible: boolean; color: [number, number, number]; min: number; max: number };
  /** Upper end of the slider track: the channel's own scale (see utils/intensity). */
  trackMax: number;
  /**
   * Largest number the format can hold. A typed value is limited by this only:
   * clamping it to the track would silently rewrite a value chosen on purpose,
   * e.g. to match a dim channel to a bright one's display range.
   */
  typedMax: number;
  onToggle: () => void;
  onColor: (color: [number, number, number]) => void;
  onRange: (min: number, max: number) => void;
  onAuto?: () => void;
  /** Drawn between the colours and the sliders. */
  children?: ReactNode;
}

/** Visibility, colour and Min/Max of one channel. */
export function ChannelControls({
  index, name, note, channel, trackMax, typedMax, onToggle, onColor, onRange, onAuto, children,
}: Props) {
  const { min, max } = channel;
  const css = `rgb(${channel.color.join(',')})`;
  return (
    <div className="p-3 border-b border-[var(--border)]">
      <div className="flex items-center gap-2 mb-2">
        <button
          onClick={onToggle}
          aria-pressed={channel.visible}
          aria-label={`${name} を表示`}
          title={`表示 / 非表示${index < 9 ? ` (${index + 1})` : ''}`}
          className="w-5 h-5 rounded border-2 flex items-center justify-center shrink-0"
          style={{ borderColor: css, backgroundColor: channel.visible ? css : 'transparent' }}
        >
          {channel.visible && (
            <svg className="w-3 h-3 text-black" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 6l3 3 5-5" />
            </svg>
          )}
        </button>
        <span className="text-sm font-medium flex-1 min-w-0 truncate" title={name}>
          {name}
          {note && (
            <span className="ml-1 text-[10px] text-[var(--text-secondary)] font-normal">{note}</span>
          )}
        </span>
        {onAuto && (
          <button
            onClick={onAuto}
            className="text-xs text-[var(--text-secondary)] hover:text-white transition"
            title="Auto contrast"
          >
            Auto
          </button>
        )}
      </div>

      <div className="flex gap-[3px] mb-2">
        {LUTS.map((lut) => (
          <button
            key={lut.name}
            onClick={() => onColor(lut.color)}
            className="h-4 min-w-0 flex-1 rounded-sm border border-white/20 hover:scale-110 transition"
            style={{ backgroundColor: `rgb(${lut.color.join(',')})` }}
            title={lut.name}
          />
        ))}
      </div>

      {children}

      <div className="flex items-center gap-2 mt-2">
        <span className="text-[10px] text-[var(--text-secondary)] w-7">Min</span>
        <input
          type="range"
          min={0}
          max={trackMax}
          value={min}
          aria-label={`${name} Min`}
          onChange={(e) => onRange(Number(e.target.value), max)}
          className="flex-1 min-w-0"
        />
        <EditableNumber
          value={Math.round(min)} min={0} max={typedMax} onChange={(v) => onRange(v, max)}
        />
      </div>
      <div className="flex items-center gap-2 mt-1">
        <span className="text-[10px] text-[var(--text-secondary)] w-7">Max</span>
        <input
          type="range"
          min={0}
          max={trackMax}
          value={max}
          aria-label={`${name} Max`}
          onChange={(e) => onRange(min, Number(e.target.value))}
          className="flex-1 min-w-0"
        />
        <EditableNumber
          value={Math.round(max)} min={0} max={typedMax} onChange={(v) => onRange(min, v)}
        />
      </div>
    </div>
  );
}
