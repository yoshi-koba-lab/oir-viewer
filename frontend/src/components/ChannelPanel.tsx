import { useState } from 'react';
import { adoptIfReoriented, reloadActiveChannelData } from '../hooks/useImageLoader';
import { useImageStore } from '../stores/imageStore';
import { useViewStore } from '../stores/viewStore';
import { effectiveScale, fullScaleFor } from '../utils/intensity';
import { resetSettings } from '../utils/settingsStore';
import { ChannelControls } from './ChannelControls';
import { Histogram } from './Histogram';

export function ChannelPanel() {
  const metadata = useImageStore((s) => s.metadata);
  const channels = useImageStore((s) => s.channels);
  const toggleChannel = useImageStore((s) => s.toggleChannel);
  const setChannelColor = useImageStore((s) => s.setChannelColor);
  const setChannelRange = useImageStore((s) => s.setChannelRange);
  const autoContrastChannel = useImageStore((s) => s.autoContrastChannel);
  const autoContrastAll = useImageStore((s) => s.autoContrastAll);
  const activeImageId = useImageStore((s) => s.activeImageId);
  const sourceViewDefaults = useImageStore((s) => s.sourceViewDefaults);
  const resetActiveImageToSource = useImageStore((s) => s.resetActiveImageToSource);
  const setLoadError = useImageStore((s) => s.setLoadError);
  const viewMode = useViewStore((s) => s.viewMode);
  const [resetting, setResetting] = useState(false);

  const resetToSource = async () => {
    if (!activeImageId || !sourceViewDefaults[activeImageId]) return;
    const resetId = activeImageId;
    const resetIdentity = metadata?.source_identity;
    const resetRevision = metadata?.source_revision;
    if (!window.confirm(
      'このファイルの色・表示チャンネル・Min/Max・Z/T・MIP/投影を、元ファイルを開いた直後の設定に戻します。\n保存済みの調整内容は元に戻せません。続行しますか？',
    )) return;

    setResetting(true);
    setLoadError(null);
    try {
      if (!resetActiveImageToSource()) throw new Error('元ファイルの初期設定を取得できません');
      // resetSettings synchronously drops an unsent old snapshot before its
      // promise is awaited; its queue then puts DELETE after any PUT in flight.
      const [restoredMetadata] = await Promise.all([
        resetSettings(activeImageId),
        reloadActiveChannelData(activeImageId),
      ]);
      // A reset also returns the planes to their stored orientation.
      await adoptIfReoriented(activeImageId, restoredMetadata);
    } catch (e) {
      const current = useImageStore.getState();
      if (current.activeImageId === resetId
          && current.metadata?.source_identity === resetIdentity
          && current.metadata?.source_revision === resetRevision) {
        setLoadError(`表示設定をリセットできません: ${e instanceof Error ? e.message : e}`);
      }
    } finally {
      setResetting(false);
    }
  };

  if (!metadata) return null;

  return (
    <div className="bg-[var(--bg-panel)] flex flex-col">
      <div className="p-3 border-b border-[var(--border)] flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Channels</h3>
        <button
          onClick={autoContrastAll}
          className="text-xs px-2 py-1 rounded bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] transition"
        >
          Auto All
        </button>
      </div>

      {viewMode === '2d' && (
        <div className="p-2 border-b border-[var(--border)]">
          <button
            onClick={resetToSource}
            disabled={resetting || !activeImageId || !sourceViewDefaults[activeImageId]}
            aria-busy={resetting}
            className="w-full text-xs px-2 py-1.5 rounded bg-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-white disabled:opacity-40 disabled:hover:bg-[var(--border)] transition"
          >
            {resetting ? (
              <span className="flex w-full flex-col items-center gap-1">
                <span>戻しています…</span>
                <progress
                  max={100}
                  aria-label="2D表示設定のリセット待ち"
                  className="h-1 w-full accent-[var(--accent)]"
                />
              </span>
            ) : '元ファイルの設定に全て戻す'}
          </button>
        </div>
      )}

      {(viewMode === '3d' ? channels.slice(0, 4) : channels).map((ch, i) => (
        <ChannelControls
          // A number half typed for one image must not be taken for the next one.
          key={`${activeImageId}-${i}`}
          index={i}
          name={metadata.channel_names[i] || `Ch${i}`}
          note={metadata.channel_types?.[i] === 'transmitted' ? '透過光' : undefined}
          channel={ch}
          // The track spans the channel's own scale, not the declared bit depth:
          // 12-bit data topping out near 600 gave a 0..4095 slider whose upper 86%
          // did nothing, which is why the contrast read as broken. It is a stored
          // value, not one derived from `max` here — see ChannelState.controlMax.
          trackMax={effectiveScale(ch.controlMax, metadata.bit_depth)}
          typedMax={fullScaleFor(metadata.bit_depth)}
          onToggle={() => toggleChannel(i)}
          onColor={(color) => setChannelColor(i, color)}
          onRange={(min, max) => setChannelRange(i, min, max)}
          onAuto={() => autoContrastChannel(i)}
        >
          <Histogram channelIndex={i} />
        </ChannelControls>
      ))}
    </div>
  );
}
