import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  closeImages, imageOperationIsBusy, showImage,
} from '../hooks/useImageLoader';
import { useReorderDrag } from '../hooks/useReorderDrag';
import { useGalleryStore, type GalleryChannel } from '../stores/galleryStore';
import { useImageStore } from '../stores/imageStore';
import { useOperationStore } from '../stores/operationStore';
import type { ImageListItem, Overview } from '../utils/api';
import { pruneFileSelection } from '../utils/fileManager';
import {
  autoColumns, clickSelection, commonWindows, widenSeen, type Seen,
} from '../utils/gallery';
import { displayScaleFor, fullScaleFor } from '../utils/intensity';
import {
  overviewKey, overviewRequest, requestOverview, type OverviewPlane,
} from '../utils/overviewCache';
import { applyRangesToTabs, galleryLook, startingLook, tabChannels } from '../utils/tabLook';
import { ChannelControls } from './ChannelControls';
import { FigureDialog } from './FigureDialog';
import { GalleryTile } from './GalleryTile';
import { ScalebarSettings } from './ScalebarSettings';

const GAP = 10;
const button = 'px-2 py-1 rounded text-xs bg-[var(--border)] text-[var(--text-secondary)] '
  + 'enabled:hover:text-white disabled:opacity-40 transition';
const toggled = 'px-2 py-1 rounded text-xs bg-[var(--accent)] text-white transition';

/**
 * Keep the shared look covering every channel of every open image. A channel it
 * has nothing for, as after opening an image with more of them, would be drawn
 * through each image's own Min/Max on a page that promises one for all.
 */
function useCompleteLook(images: readonly ImageListItem[], plane: OverviewPlane): void {
  const known = useGalleryStore((s) => s.look.length);
  const completeLook = useGalleryStore((s) => s.completeLook);
  useEffect(() => {
    const lacking = images.filter((image) => image.num_channels > known)
      .sort((a, b) => b.num_channels - a.num_channels);
    let current = true;
    let release = () => {};
    void (async () => {
      for (const image of lacking) {
        const request = overviewRequest(image, plane);
        const asked = requestOverview(overviewKey(image, request), request);
        release = asked.release;
        try {
          const overview = await asked.promise;
          if (current) completeLook(galleryLook(overview, tabChannels(image.id), null));
          return;
        } catch {
          if (!current) return;
          // Its own tile says why it cannot be read; the next image may do.
        }
      }
    })();
    return () => { current = false; release(); };
  }, [images, known, plane, completeLook]);
}

/**
 * Every open image on one page, through one Min/Max.
 *
 * Judging a set by flipping tabs compares each image with a memory of the last
 * one, usually under a different stretch. Here they sit side by side under the
 * same window, and the rejects can be closed on the spot.
 */
export function GalleryView() {
  const imageList = useImageStore((s) => s.imageList);
  const activeImageId = useImageStore((s) => s.activeImageId);
  const metadata = useImageStore((s) => s.metadata);
  const t = useImageStore((s) => s.currentT);
  const setLoadError = useImageStore((s) => s.setLoadError);
  // Read for their change only: `tabChannels` looks them up per image.
  useImageStore((s) => s.channels);
  useImageStore((s) => s.imageViewStates);
  const {
    columns, mip, z, shared, look, selected, setColumns, setMip, setZ, setShared, adoptLook,
    editLook, setSelected,
  } = useGalleryStore();
  const busy = useOperationStore((s) => !!s.threeDSave || !!s.imageLoad);
  const [closing, setClosing] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [applied, setApplied] = useState('');
  /** Images being arranged as a figure; null = that dialog is closed. */
  const [figure, setFigure] = useState<ImageListItem[] | null>(null);
  const drag = useReorderDrag();
  const anchor = useRef<string | null>(null);

  const ids = useMemo(() => imageList.map((image) => image.id), [imageList]);
  const chosen = useMemo(() => pruneFileSelection(selected, imageList), [selected, imageList]);
  const lastZ = Math.max(0, ...imageList.map((image) => image.num_z - 1));

  // Start from the tab that was on display. A look adjusted here is kept while
  // any image it was adjusted for is still open.
  useEffect(() => {
    const open = new Set(useImageStore.getState().imageList.map((image) => image.id));
    if (!useGalleryStore.getState().editedFor.some((id) => open.has(id))) adoptLook(startingLook());
  }, [adoptLook]);

  // Tile width follows the window.
  const gridRef = useRef<HTMLDivElement>(null);
  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const observer = new ResizeObserver(() => setGridWidth(grid.clientWidth));
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);
  const perRow = columns ?? autoColumns(imageList.length);
  const tile = Math.max(0, Math.floor((gridWidth - GAP * (perRow - 1)) / perRow));
  const plane: OverviewPlane = useMemo(() => ({ mip, z, t }), [mip, z, t]);
  useCompleteLook(imageList, plane);

  const [seen, setSeen] = useState<Seen>({ maxima: [], widest: null });
  const measured = useCallback((overview: Overview) => {
    setSeen((previous) => widenSeen(previous, overview));
  }, []);

  const pick = useCallback((id: string, shift: boolean) => {
    const store = useGalleryStore.getState();
    const { imageList: open } = useImageStore.getState();
    store.setSelected(clickSelection(
      open.map((image) => image.id), store.selected, id, anchor.current, shift,
    ));
    anchor.current = id;
  }, []);

  const edit = (channel: number, change: Partial<GalleryChannel>) => {
    setApplied('');
    editLook([{ channel, change }], ids);
  };

  const autoFromAll = async () => {
    setMeasuring(true);
    setApplied('');
    try {
      const overviews = await Promise.all(imageList.map((item) => {
        const request = overviewRequest(item, plane);
        return requestOverview(overviewKey(item, request), request).promise;
      }));
      overviews.forEach(measured);
      editLook(
        commonWindows(overviews.map((overview) => overview.levels))
          .map(([min, max], channel) => ({ channel, change: { min, max } })),
        ids,
      );
    } catch (e) {
      setLoadError(`全画像の明るさを調べられません: ${e instanceof Error ? e.message : e}`);
    } finally {
      setMeasuring(false);
    }
  };

  const applyToTabs = () => {
    setApplied(applyRangesToTabs(
      imageList,
      look.map(({ min, max }) => ({ enabled: true, min: Math.round(min), max: Math.round(max) })),
      setLoadError,
    ));
  };

  const close = async (which: readonly string[]) => {
    if (closing || busy || which.length === 0 || imageOperationIsBusy()) return;
    setClosing(true);
    try {
      await closeImages(which);
    } finally {
      setClosing(false);
    }
  };

  const locked = busy || closing;
  const mostChannels = Math.max(0, ...imageList.map((image) => image.num_channels));
  /** The image that names channel `c`: the one on display, if it has it. */
  const withChannel = (c: number) => (
    [metadata, seen.widest].find((image) => image && c < image.num_channels));
  return (
    <div className="flex flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-xs">
          <span className="font-medium">{imageList.length} 枚</span>
          <button
            className={button}
            onClick={() => setSelected(chosen.size === ids.length ? new Set() : new Set(ids))}
          >
            {chosen.size === ids.length ? '選択を解除' : '全て選択'}
          </button>
          {chosen.size > 0 ? (
            <>
              <span className="text-[var(--text-secondary)]">選択中 {chosen.size} 枚</span>
              <button className={button} disabled={locked} onClick={() => close([...chosen])}>
                選択した画像を閉じる
              </button>
              <button
                className={button}
                disabled={locked || chosen.size === ids.length}
                onClick={() => close(ids.filter((id) => !chosen.has(id)))}
              >
                選択以外を閉じる
              </button>
            </>
          ) : (
            <span className="min-w-0 truncate text-[var(--text-secondary)]">
              クリックで選択（Shiftで範囲）、ダブルクリックで開く、名前のドラッグで並べ替え
            </span>
          )}
          <button
            className={`${toggled} ml-auto disabled:opacity-40`}
            disabled={locked || imageList.length === 0}
            onClick={() => setFigure(
              chosen.size > 0 ? imageList.filter((image) => chosen.has(image.id)) : imageList,
            )}
            title="選択した画像（なければ全部）を、名前とスケールバー付きの1つの図にまとめて保存します"
          >
            図にする{chosen.size > 0 ? `（${chosen.size} 枚）` : ''}
          </button>
          <label className="flex items-center gap-2 text-[var(--text-secondary)]">
            1行 {perRow} 枚
            <input
              type="range"
              min={1}
              max={8}
              value={perRow}
              onChange={(e) => setColumns(Number(e.target.value))}
              aria-label="1行に並べる枚数"
              className="w-24"
            />
          </label>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3" style={{ scrollbarGutter: 'stable' }}>
          <div
            ref={gridRef}
            role="listbox"
            aria-multiselectable
            aria-label="開いている画像の一覧"
            className="grid"
            style={{ gap: GAP, gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
          >
            {tile > 0 && imageList.map((item: ImageListItem) => (
              <GalleryTile
                key={item.id}
                item={item}
                plane={plane}
                width={tile}
                look={shared ? look : null}
                own={tabChannels(item.id)}
                referenceNames={shared ? metadata?.channel_names : undefined}
                active={item.id === activeImageId}
                selected={chosen.has(item.id)}
                dragging={item.id === drag.draggingId}
                dropSide={drag.dropTarget?.id === item.id
                  ? (drag.dropTarget.before ? 'before' : 'after') : null}
                dragSource={drag.dragSource(item.id)}
                dropZone={drag.dropZone(item.id)}
                onPick={pick}
                onOpen={showImage}
                onMeasured={measured}
              />
            ))}
          </div>
        </div>
      </div>

      <aside className="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-[var(--border)] bg-[var(--bg-panel)]">
        {lastZ > 0 && (
          <div className="border-b border-[var(--border)] p-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="mr-1 text-[var(--text-secondary)]">表示面</span>
              <button className={mip ? toggled : button} onClick={() => setMip(true)}>MIP</button>
              <button className={mip ? button : toggled} onClick={() => setMip(false)}>Z</button>
              {!mip && (
                <span className="ml-auto font-mono text-[var(--text-secondary)]">
                  {Math.min(z, lastZ) + 1}/{lastZ + 1}
                </span>
              )}
            </div>
            {!mip && (
              <>
                <input
                  type="range"
                  min={0}
                  max={lastZ}
                  value={Math.min(z, lastZ)}
                  onChange={(e) => setZ(Number(e.target.value))}
                  aria-label="全画像に共通のZ"
                  className="mt-2 w-full"
                />
                <p className="mt-1 text-[10px] text-[var(--text-secondary)]">
                  Zの枚数が少ない画像は最後の面を表示します。
                </p>
              </>
            )}
          </div>
        )}

        <div className="border-b border-[var(--border)] p-3 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="mr-1 text-[var(--text-secondary)]">明るさ</span>
            <button className={shared ? toggled : button} onClick={() => setShared(true)}>
              全画像で共通
            </button>
            <button className={shared ? button : toggled} onClick={() => setShared(false)}>
              タブごと
            </button>
          </div>
          {shared ? (
            <div className="mt-2 flex flex-col gap-1.5">
              <button
                className={button}
                disabled={measuring}
                onClick={autoFromAll}
                title="各画像のAuto範囲のうち、最小のMinと最大のMaxを使います。どの画像も白飛びしません。"
              >
                {measuring ? '調べています…' : 'Auto（全画像から）'}
              </button>
              <button className={button} onClick={() => { setApplied(''); adoptLook(startingLook()); }}>
                表示中のタブの設定を使う
              </button>
              <button
                className={button}
                disabled={locked || look.length === 0}
                onClick={applyToTabs}
                title="ここの Min / Max を、開いている全てのタブの設定にします。色と表示/非表示は変えません。"
              >
                この Min / Max を全タブに反映
              </button>
              {applied && <p className="text-[10px] text-emerald-300">{applied}</p>}
            </div>
          ) : (
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              各タブで設定した色・Min / Max で表示しています。明るさの違いは設定の違いを含みます。
            </p>
          )}
        </div>

        {shared && look.slice(0, mostChannels).map((channel, c) => (
          <ChannelControls
            key={c}
            index={c}
            name={withChannel(c)?.channel_names[c] || `Ch${c}`}
            note={withChannel(c)?.channel_types?.[c] === 'transmitted' ? '透過光' : undefined}
            channel={channel}
            // For images of any depth: the one on display may have the fewest bits.
            trackMax={Math.max(
              seen.maxima[c] ? displayScaleFor(seen.maxima[c], 16)
                : fullScaleFor(metadata?.bit_depth ?? 16),
              Math.round(channel.max),
            )}
            typedMax={fullScaleFor(16)}
            onToggle={() => edit(c, { visible: !channel.visible })}
            onColor={(color) => edit(c, { color })}
            onRange={(min, max) => edit(c, { min: Math.min(min, max), max: Math.max(min, max) })}
          />
        ))}
        <ScalebarSettings />
      </aside>
      {figure && <FigureDialog items={figure} plane={plane} onClose={() => setFigure(null)} />}
    </div>
  );
}
