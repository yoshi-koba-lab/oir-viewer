import { useEffect, useRef, useCallback } from 'react';
import { useImageStore } from '../stores/imageStore';
import { useViewStore } from '../stores/viewStore';
import { EditableNumber } from './EditableNumber';

export function DimensionSliders() {
  const metadata = useImageStore((s) => s.metadata);
  const currentT = useImageStore((s) => s.currentT);
  const setCurrentT = useImageStore((s) => s.setCurrentT);
  const { playingT, setPlayingT } = useViewStore();
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Time playback
  useEffect(() => {
    if (playingT && metadata && metadata.num_t > 1) {
      timerRef.current = setInterval(() => {
        const store = useImageStore.getState();
        const next = (store.currentT + 1) % store.metadata!.num_t;
        store.setCurrentT(next);
      }, 500);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [playingT, metadata]);

  const togglePlay = useCallback(() => {
    setPlayingT(!playingT);
  }, [playingT, setPlayingT]);

  // Bottom bar now only hosts the T (time) slider; Z lives in the left strip.
  if (!metadata || metadata.num_t <= 1) return null;

  return (
    <div className="bg-[var(--bg-secondary)] border-t border-[var(--border)] px-4 py-2 flex items-center gap-6">
      <div className="flex items-center gap-2 flex-1">
        <span className="text-xs font-mono text-[var(--text-secondary)] w-6">T</span>
        <button
          onClick={togglePlay}
          className="text-xs w-6 h-6 flex items-center justify-center rounded hover:bg-[var(--border)] transition"
        >
          {playingT ? (
            <svg className="w-3 h-3" viewBox="0 0 12 12" fill="currentColor">
              <rect x="2" y="2" width="3" height="8" />
              <rect x="7" y="2" width="3" height="8" />
            </svg>
          ) : (
            <svg className="w-3 h-3" viewBox="0 0 12 12" fill="currentColor">
              <polygon points="2,1 11,6 2,11" />
            </svg>
          )}
        </button>
        <input
          type="range"
          min={0}
          max={metadata.num_t - 1}
          value={currentT}
          onChange={(e) => setCurrentT(Number(e.target.value))}
          className="flex-1"
        />
        <span className="text-xs font-mono text-[var(--text-secondary)] w-12 text-right">
          {currentT}/{metadata.num_t - 1}
        </span>
      </div>
    </div>
  );
}

/** Vertical Z (depth) slider shown on the left edge of the viewport. Top = z0. */
export function ZSliderVertical() {
  const activeImageId = useImageStore((s) => s.activeImageId);
  const metadata = useImageStore((s) => s.metadata);
  const currentZ = useImageStore((s) => s.currentZ);
  const showMIP = useImageStore((s) => s.showMIP);
  const setCurrentZ = useImageStore((s) => s.setCurrentZ);
  const setShowMIP = useImageStore((s) => s.setShowMIP);

  if (!metadata || metadata.num_z <= 1) return null;

  const stepBtn =
    'text-xs w-6 h-6 flex items-center justify-center rounded bg-[var(--border)] text-[var(--text-secondary)] hover:text-white disabled:opacity-30 transition shrink-0';

  return (
    // min-h-0 + a shrinkable track keep the Z number and MIP toggle on screen at
    // short window heights; without it the flex-1 range pushed them out of view.
    <div className="flex flex-col items-center gap-2 py-3 px-2 bg-[var(--bg-secondary)] border-r border-[var(--border)] shrink-0 min-h-0 overflow-hidden select-none">
      <span className="text-xs font-mono text-[var(--text-secondary)]">Z</span>

      {/* Up = toward z0 (shallower) */}
      <button
        onClick={() => setCurrentZ(currentZ - 1)}
        disabled={showMIP || currentZ === 0}
        className={stepBtn}
        title="Previous Z (↑ / ←)"
      >
        &#9650;
      </button>

      {/* Vertical range: top = min (z0), bottom = max (deepest).
          `direction: rtl` would invert that and fight the ▲/▼ buttons, so keep ltr. */}
      <input
        type="range"
        min={0}
        max={metadata.num_z - 1}
        value={currentZ}
        onChange={(e) => setCurrentZ(Number(e.target.value))}
        disabled={showMIP}
        title={`Z position (${currentZ + 1}/${metadata.num_z}) — top is the first slice`}
        className="flex-1 min-h-0 accent-[var(--accent)] disabled:opacity-40"
        style={{ writingMode: 'vertical-lr', width: '22px', minHeight: '48px' }}
      />

      {/* Down = toward last slice (deeper) */}
      <button
        onClick={() => setCurrentZ(currentZ + 1)}
        disabled={showMIP || currentZ === metadata.num_z - 1}
        className={stepBtn}
        title="Next Z (↓ / →)"
      >
        &#9660;
      </button>

      <div className={`flex flex-col items-center gap-0.5 text-xs font-mono text-[var(--text-secondary)] ${
        showMIP ? 'opacity-40' : ''
      }`}>
        <EditableNumber
          key={activeImageId}
          narrow
          label="Z"
          value={currentZ + 1}
          min={1}
          max={metadata.num_z}
          onChange={(shown) => setCurrentZ(shown - 1)}
          disabled={showMIP}
        />
        <span>/{metadata.num_z}</span>
      </div>

      <button
        onClick={() => setShowMIP(!showMIP)}
        className={`text-xs px-2 py-1 rounded transition shrink-0 ${
          showMIP
            ? 'bg-[var(--accent)] text-white'
            : 'bg-[var(--border)] text-[var(--text-secondary)] hover:text-white'
        }`}
        title="Maximum Intensity Projection (M)"
      >
        MIP
      </button>
    </div>
  );
}
