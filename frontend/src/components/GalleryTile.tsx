import { memo, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { GalleryChannel } from '../stores/galleryStore';
import type { ChannelState } from '../stores/imageStore';
import { useViewStore } from '../stores/viewStore';
import type { ImageListItem, Overview } from '../utils/api';
import { compositeBlocks, type CompositeChannel } from '../utils/composite';
import { shortenName } from '../utils/fileManager';
import { blockSize } from '../utils/gallery';
import {
  overviewKey, overviewRequest, requestOverview, type OverviewPlane,
} from '../utils/overviewCache';
import { scalebarMetrics } from '../utils/scalebar';
import { galleryLook } from '../utils/tabLook';
import { ScalebarOverlay } from './ScalebarOverlay';

/** Width of the tile's border (`border-2`), in CSS pixels. */
const FRAME = 2;
/** A slider that has not moved for this long has come to rest. */
const REST_MS = 150;

interface Props {
  item: ImageListItem;
  plane: OverviewPlane;
  /** Width of the whole tile, in CSS pixels. */
  width: number;
  /** The look shared by all images, or null to use the tab's own. */
  look: readonly GalleryChannel[] | null;
  own: readonly ChannelState[] | null;
  /** Channel names the shared look was made for. */
  referenceNames?: readonly string[];
  active: boolean;
  selected: boolean;
  dragging: boolean;
  dropSide: 'before' | 'after' | null;
  dragSource: { onDragStart: (e: DragEvent) => void; onDragEnd: () => void };
  dropZone: { onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void };
  onPick: (id: string, shift: boolean) => void;
  onOpen: (id: string) => void;
  onMeasured: (overview: Overview) => void;
}

/**
 * The picture for `item`, keeping the last one on screen while the next loads.
 * One that is not wanted gives its planes back; the store decides what to keep.
 */
function useOverview(item: ImageListItem, plane: OverviewPlane, wanted: boolean) {
  const request = useMemo(() => overviewRequest(item, plane), [item, plane]);
  const key = overviewKey(item, request);
  const [loaded, setLoaded] = useState<{ key: string; overview: Overview } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    const { promise, release } = requestOverview(key, request);
    promise.then(
      (overview) => { if (current) setLoaded({ key, overview }); },
      (e) => { if (current) setFailed({ key, message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { current = false; release(); };
  }, [key, request, wanted]);
  useEffect(() => {
    if (!wanted) return;
    return () => setLoaded((last) => last && { key: '', overview: { ...last.overview, planes: [] } });
  }, [wanted]);
  return {
    overview: loaded?.overview ?? null,
    pending: loaded?.key !== key,
    error: failed?.key === key ? failed.message : null,
  };
}

/** One open image in the gallery. Loads and draws only while near the screen. */
export const GalleryTile = memo(function GalleryTile({
  item, plane, width, look, own, referenceNames, active, selected, dragging, dropSide,
  dragSource, dropZone, onPick, onOpen, onMeasured,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry.isIntersecting), { rootMargin: '300px' },
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const { overview, pending, error } = useOverview(item, plane, near);
  useEffect(() => { if (overview) onMeasured(overview); }, [overview, onMeasured]);

  const channels = useMemo((): CompositeChannel[] => (
    overview ? galleryLook(overview, own, look)
      .map((channel, c) => ({ ...channel, data: overview.planes[c] })) : []
  ), [overview, look, own]);

  const side = width - 2 * FRAME;
  const block = blockSize(
    Math.max(overview?.width ?? 1, overview?.height ?? 1), side, window.devicePixelRatio);
  const drawn = useRef<Overview | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !overview) return;
    const again = drawn.current === overview;
    drawn.current = overview;
    if (overview.planes.length === 0) {
      canvas.width = 0; // off the screen, it needs no memory
      return;
    }
    const draw = (quick: boolean) => {
      const { pixels, width: w, height: h } = compositeBlocks(
        channels, overview.width, overview.height, quick ? Math.max(2, block) : block, quick);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      context.putImageData(new ImageData(pixels, w, h), 0, 0);
    };
    // The same picture in another look: a slider is being dragged, over a page of
    // tiles. A quarter of the pixels or fewer has to do until it rests.
    draw(again);
    if (!again) return;
    const rest = window.setTimeout(() => draw(false), REST_MS);
    return () => window.clearTimeout(rest);
  }, [overview, channels, block]);

  // The scale bar is laid out against the image itself, not the square around it.
  const scalebarUm = useViewStore((s) => s.scalebarUm);
  const zoom = side / Math.max(item.width, item.height, 1);
  const metrics = overview
    ? scalebarMetrics(
      overview.metadata.pixel_size_x, zoom, scalebarUm, Math.min(90, width / 3), item.width * zoom * 0.6,
    ) : null;
  const geometry = useMemo(() => ({
    imgW: item.width, imgH: item.height, zoom, panX: 0, panY: 0,
  }), [item.width, item.height, zoom]);

  const names = overview?.metadata.channel_names;
  const otherChannels = !!names && !!referenceNames && names.join('\n') !== referenceNames.join('\n');
  return (
    <div
      ref={rootRef}
      role="option"
      aria-selected={selected}
      aria-label={item.filename}
      tabIndex={0}
      {...dropZone}
      onClick={(e) => onPick(item.id, e.shiftKey)}
      onDoubleClick={() => onOpen(item.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen(item.id);
        else if (e.key === ' ') { e.preventDefault(); onPick(item.id, e.shiftKey); }
      }}
      className={`relative cursor-pointer select-none overflow-hidden rounded border-2 bg-[var(--bg-secondary)] outline-none
        focus-visible:ring-2 focus-visible:ring-white/60 ${
          selected ? 'border-[var(--accent)]' : 'border-transparent hover:border-[var(--border)]'
        } ${dragging ? 'opacity-40' : ''}`}
      title={`${item.filename}\n${item.width}×${item.height}, ${item.num_channels}ch, Z${item.num_z}`}
    >
      {dropSide && (
        <div className={`absolute inset-y-0 z-20 w-1 bg-[var(--accent)] ${dropSide === 'before' ? 'left-0' : 'right-0'}`} />
      )}
      <div className="relative aspect-square bg-black">
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full object-contain" />
        {overview && <ScalebarOverlay metrics={metrics} geometry={geometry} pad={8} />}
        {(error || (pending && near)) && (
          <div className="absolute inset-x-0 top-0 bg-black/60 px-2 py-1 text-[10px] text-white">
            {error ?? '読み込み中…'}
          </div>
        )}
      </div>
      <div
        draggable
        {...dragSource}
        title={`${item.filename}\nドラッグで並べ替え`}
        className="flex items-center gap-1.5 px-2 py-1 text-[11px]"
      >
        <span
          aria-hidden
          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[9px] leading-none ${
            selected ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-white/30'
          }`}
        >
          {selected ? '✓' : ''}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-secondary)]">
          {shortenName(item.filename, Math.max(12, Math.floor(width / 7.5) - (active ? 11 : 5)))}
        </span>
        {active && <span className="shrink-0 text-[10px] text-[var(--accent-hover)]">表示中</span>}
      </div>
      {!look && !own && (
        <p className="px-2 pb-1 text-[10px] text-[var(--text-secondary)]">
          まだ表示していないタブ（ファイルの初期設定）
        </p>
      )}
      {otherChannels && (
        <p className="px-2 pb-1 text-[10px] text-amber-400" title={names.join(' / ')}>
          チャンネル構成が表示中のタブと異なります
        </p>
      )}
    </div>
  );
});
