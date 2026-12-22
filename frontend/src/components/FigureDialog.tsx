import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { imageOperationIsBusy } from '../hooks/useImageLoader';
import { channelLabelsFor, useFigureStore, type FigureOptions } from '../stores/figureStore';
import { useGalleryStore } from '../stores/galleryStore';
import { useImageStore } from '../stores/imageStore';
import { threeDSaveIsBusy } from '../stores/operationStore';
import { useViewStore } from '../stores/viewStore';
import {
  chooseFolder, OverwriteConflict, previewFigure, saveFigure,
  type ExportJobProgress, type FigurePreview, type FigureRequest, type ImageListItem,
  type Overview,
} from '../utils/api';
import { distinctParts, figureGrid, figureScalebarUm, sharedStart } from '../utils/figure';
import {
  overviewKey, overviewRequest, requestOverview, type OverviewPlane,
} from '../utils/overviewCache';
import { defaultOutputDir, filenameProblem, joinPath, stemOf } from '../utils/paths';
import { hexToRgb } from '../utils/saveScalebar';
import { galleryLook, tabChannels } from '../utils/tabLook';
import { EditableNumber } from './EditableNumber';
import { OverwriteConfirm, Section } from './SaveDialog';

/** An A4 page less two margins of 25 mm. */
const A4_HEIGHT_MM = 247;

const field = 'min-w-0 px-2 py-1 rounded bg-[var(--bg-primary)] border border-[var(--border)] text-xs '
  + 'text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Props {
  /** The images to show, in this order. */
  items: readonly ImageListItem[];
  /** The plane the gallery shows. */
  plane: OverviewPlane;
  onClose: () => void;
}

type ImageFacts = Pick<Overview, 'metadata' | 'levels'>;

/** What each image says about itself; null until all have answered. */
function useImageFacts(items: readonly ImageListItem[], plane: OverviewPlane) {
  const [facts, setFacts] = useState<readonly ImageFacts[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    const requests = items.map((item) => {
      const request = overviewRequest(item, plane);
      return requestOverview(overviewKey(item, request), request);
    });
    Promise.all(requests.map(({ promise }) => promise)).then(
      (overviews) => {
        if (current) setFacts(overviews.map(({ metadata, levels }) => ({ metadata, levels })));
      },
      (e) => { if (current) setError(message(e)); },
    );
    return () => { current = false; requests.forEach(({ release }) => release()); };
  }, [items, plane]);
  return { facts, error };
}

/** The figure as the backend draws it, shortly after the last change. */
function usePreview(request: FigureRequest | null, width: number) {
  const body = request && JSON.stringify(request);
  const [shown, setShown] = useState<
    { body: string; preview: FigurePreview | null; error: string } | null
  >(null);
  useEffect(() => {
    if (!body) return;
    let current = true;
    const timer = window.setTimeout(() => {
      previewFigure(JSON.parse(body), width).then(
        (preview) => { if (current) setShown({ body, preview, error: '' }); },
        (e) => {
          if (current) setShown((last) => ({ body, preview: last?.preview ?? null, error: message(e) }));
        },
      );
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [body, width]);
  return { preview: shown?.preview ?? null, error: shown?.error ?? '', current: shown?.body === body };
}

/**
 * Arrange the images of the gallery as a figure and save it as one file.
 *
 * The page on the left is drawn by the code that writes the file, so what is
 * seen is what is saved.
 */
export function FigureDialog({ items, plane, onClose }: Props) {
  const { options, setOptions, imageLabels, setImageLabel, setChannelLabel } = useFigureStore();
  const channelLabels = useFigureStore((s) => s.channelLabels);
  const labelledFor = useFigureStore((s) => s.labelledFor);
  const shared = useGalleryStore((s) => s.shared);
  const look = useGalleryStore((s) => s.look);
  const barColor = useViewStore((s) => s.scalebarColor);
  const barPos = useViewStore((s) => s.scalebarPos);
  const { facts, error: metadataError } = useImageFacts(items, plane);
  const metas = useMemo(() => facts?.map(({ metadata }) => metadata), [facts]);

  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const stems = useMemo(() => items.map((item) => stemOf(item.filename)), [items]);
  const defaults = useMemo(() => distinctParts(stems), [stems]);
  const names = metas?.[0].channel_names;
  const odd = metas?.find((meta) => meta.channel_names.join('\n') !== names?.join('\n'));
  const typed = channelLabelsFor({ channelLabels, labelledFor }, ids);
  const labelOf = (channel: number) => typed[channel] ?? (names?.[channel] || `Ch${channel}`);

  // The gallery may still be completing the shared look; without it the images
  // would differ in Min/Max.
  const looks = useMemo(() => {
    if (shared && facts?.some(({ metadata }) => metadata.num_channels > look.length)) return undefined;
    return facts?.map((image, i) => (
      galleryLook(image, tabChannels(items[i].id), shared ? look : null)));
  }, [facts, shared, look, items]);
  const [single, setSingle] = useState<ReadonlySet<number> | null>(null);
  const singles = single ?? new Set(looks?.[0].flatMap(({ visible }, c) => (visible ? [c] : [])));

  // The bar starts at the length on screen, else at one that fits every image.
  const autoUm = useMemo(() => metas && figureScalebarUm(metas), [metas]);
  const [barUm, setBarUm] = useState<number | null>(useViewStore.getState().scalebarUm);
  const um = autoUm && (barUm ?? autoUm);

  const grid = !metas || !looks || odd ? null : figureGrid(
    items.map(({ id }, i) => ({ id, label: imageLabels[id] ?? defaults[i], look: looks[i] })),
    { ...options, single: singles, channelLabels: names!.map((_, c) => labelOf(c)) },
  );
  const problem = metadataError
    || (odd ? `${odd.filename} はチャンネル構成が違うため、同じ図に入れられません。` : '')
    || (grid && 'problem' in grid ? grid.problem : '');
  const request: FigureRequest | null = !grid || 'problem' in grid ? null : {
    ...grid,
    mip: plane.mip,
    z: plane.z,
    t: plane.t,
    width_mm: options.widthMm,
    font_pt: options.fontPt,
    gap_mm: options.gapMm,
    scalebar: options.bar === 'none' || !um ? null : {
      um, color: hexToRgb(barColor), text: options.barText, pos: barPos,
    },
    max_px: options.maxPx,
    format: options.format,
    channel_labels: names!.map((_, c) => labelOf(c)),
    image_labels: Object.fromEntries(ids.map((id, i) => [id, imageLabels[id] ?? defaults[i]])),
  };

  const paneRef = useRef<HTMLDivElement>(null);
  const [paneWidth, setPaneWidth] = useState(800);
  useEffect(() => {
    if (paneRef.current) setPaneWidth(paneRef.current.clientWidth);
  }, []);
  const { preview, error: previewError, current } = usePreview(
    request, Math.round(Math.min(2000, paneWidth * window.devicePixelRatio)));

  const [outputDir, setOutputDir] = useState(() => (
    defaultOutputDir(items[0]) || defaultOutputDir(useImageStore.getState().metadata) || '~/Desktop'));
  const [baseName, setBaseName] = useState(() => `${sharedStart(stems) || 'figure'}_figure`.replace(/^figure_figure$/, 'figure'));
  const [progress, setProgress] = useState<ExportJobProgress | null>(null);
  const [conflict, setConflict] = useState<OverwriteConflict | null>(null);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  const saving = progress !== null;

  const save = async (overwrite: boolean) => {
    if (!request || saving) return;
    if (threeDSaveIsBusy() || imageOperationIsBusy()) {
      setSaveError('画像の読み込み・切り替えが終わってから保存してください。');
      return;
    }
    const revisions = conflict?.revisions ?? {};
    setConflict(null);
    setSaveError('');
    setSaved('');
    setProgress({ phase: 'planning', completed: 0, total: 0, percent: 0, label: '保存内容を確認中…' });
    try {
      const result = await saveFigure({
        ...request,
        output_dir: outputDir.trim(),
        basename: baseName.trim(),
        record: options.record,
        overwrite,
        expected_revisions: overwrite ? revisions : {},
      }, setProgress);
      setSaved(result.saved[0]);
    } catch (e) {
      if (e instanceof OverwriteConflict) setConflict(e);
      else setSaveError(message(e));
    } finally {
      setProgress(null);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While an input method is composing, Escape is for that.
      if (e.key !== 'Escape' || e.isComposing || saving) return;
      if (conflict) setConflict(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, conflict, onClose]);

  const nameProblem = filenameProblem(baseName);
  const mergeOnly = options.arrangement === 'merge';
  const listed = looks?.[0].map((channel, c) => ({ channel, c }))
    .filter(({ channel }) => !mergeOnly || channel.visible) ?? [];
  const extension = { pdf: '.pdf', tiff: '.tif', png: '.png' }[options.format];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-5">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="図にする"
        className="flex h-full w-full max-w-[1500px] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] shadow-xl"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={paneRef} className="min-h-0 flex-1 overflow-auto bg-[#4a4a52] p-5">
            {preview && (
              <img
                src={`data:image/png;base64,${preview.png_b64}`}
                alt="図のプレビュー"
                className={`mx-auto block w-full shadow-lg transition-opacity ${current && !previewError ? '' : 'opacity-50'}`}
              />
            )}
          </div>
          <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)]">
            {problem || (current && previewError) ? (
              <span className="text-red-400">{problem || previewError}</span>
            ) : !preview || !current ? (
              <span>{metas ? '描き直しています…' : '画像を調べています…'}</span>
            ) : (
              <>
                <span>
                  {preview.width_mm.toFixed(0)} × {preview.height_mm.toFixed(0)} mm
                  {preview.height_mm > A4_HEIGHT_MM && '（A4の縦に収まりません）'}
                </span>
                {options.format !== 'pdf' && (
                  <span>{preview.width_px} × {preview.height_px} px（{preview.dpi.toFixed(0)} dpi）</span>
                )}
                {preview.problem && <span className="text-red-400">{preview.problem}</span>}
              </>
            )}
            {!shared && (
              <span className="text-amber-400">
                明るさは画像ごとの設定です。比べる図では、一覧で「全画像で共通」を選んでください。
              </span>
            )}
          </div>
        </div>

        <div className="flex w-[340px] shrink-0 flex-col border-l border-[var(--border)]">
          <fieldset disabled={saving} className="min-h-0 flex-1 overflow-y-auto p-4">
            <h3 className="mb-4 text-sm font-bold">図にする（{items.length} 枚）</h3>

            <Section title="並べ方">
              <Choice
                value={options.arrangement}
                onChange={(arrangement) => setOptions({
                  arrangement,
                  // Without panels of its own, a color needs a key.
                  legend: arrangement === 'merge' || (options.legend && !mergeOnly),
                })}
                choices={[['across', 'チャンネルを横に'], ['down', 'チャンネルを縦に'], ['merge', 'Mergeだけ']]}
              />
              {mergeOnly && (
                <Row label="1行の枚数">
                  <EditableNumber
                    label="1行の枚数" value={options.perRow} min={1} max={12}
                    onChange={(perRow) => setOptions({ perRow })}
                  />
                </Row>
              )}
            </Section>

            <Section title={mergeOnly ? 'チャンネル名' : 'パネル'}>
              <div className="flex flex-col gap-1.5">
                {listed.map(({ channel, c }) => (
                  <div key={c} className="flex items-center gap-2 text-xs">
                    {!mergeOnly && (
                      <input
                        type="checkbox"
                        checked={singles.has(c)}
                        aria-label={`${names![c]} のパネル`}
                        onChange={() => {
                          const next = new Set(singles);
                          if (!next.delete(c)) next.add(c);
                          setSingle(next);
                        }}
                        className="accent-[var(--accent)]"
                      />
                    )}
                    <span
                      className="h-3 w-3 shrink-0 rounded-sm border border-white/30"
                      style={{ backgroundColor: `rgb(${channel.color.join(',')})` }}
                    />
                    <span className="w-10 shrink-0 truncate text-[var(--text-secondary)]" title={names![c]}>
                      {names![c]}
                    </span>
                    <input
                      type="text"
                      value={labelOf(c)}
                      aria-label={`${names![c]} の表示名`}
                      placeholder="（なし）"
                      onChange={(e) => setChannelLabel(c, e.target.value, ids)}
                      className={`${field} flex-1`}
                    />
                  </div>
                ))}
                {!mergeOnly && (
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={options.merge}
                      aria-label="Mergeのパネル"
                      onChange={(e) => setOptions({ merge: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span className="w-[3.75rem] shrink-0 text-[var(--text-secondary)]">Merge</span>
                    <input
                      type="text"
                      value={options.mergeLabel}
                      aria-label="Mergeの表示名"
                      placeholder="（なし）"
                      onChange={(e) => setOptions({ mergeLabel: e.target.value })}
                      className={`${field} flex-1`}
                    />
                  </div>
                )}
              </div>
              {!mergeOnly && (
                <Row label="単独の色">
                  <Choice
                    value={options.gray}
                    onChange={(gray) => setOptions({ gray })}
                    choices={[[false, 'カラー'], [true, 'グレー']]}
                  />
                </Row>
              )}
              <Check
                checked={options.legend}
                onChange={(legend) => setOptions({ legend })}
              >
                色の凡例を上に付ける
              </Check>
            </Section>

            <Section title="画像の名前">
              <div className="flex flex-col gap-1.5">
                {items.map((item, i) => (
                  <input
                    key={item.id}
                    type="text"
                    value={imageLabels[item.id] ?? defaults[i]}
                    title={item.filename}
                    aria-label={`${item.filename} の表示名`}
                    placeholder="（なし）"
                    onChange={(e) => setImageLabel(item.id, e.target.value)}
                    className={field}
                  />
                ))}
              </div>
            </Section>

            <Section title="スケールバー">
              {metas && !autoUm ? (
                <p className="text-[10px] text-amber-400">
                  画素サイズ（µm/px）が記録されていない画像があるため、入れられません。
                </p>
              ) : (
                <>
                  <Choice
                    value={options.bar}
                    onChange={(bar) => setOptions({ bar })}
                    choices={[['none', 'なし'], ['image', '画像ごとに1つ'], ['all', '全パネル']]}
                  />
                  {options.bar !== 'none' && (
                    <>
                      <Row label="長さ">
                        <EditableNumber
                          label="スケールバーの長さ" value={um ?? 0} min={0.01} max={100000} digits={2}
                          onChange={setBarUm}
                        />
                        <span>µm</span>
                      </Row>
                      <Check
                        checked={options.barText}
                        onChange={(barText) => setOptions({ barText })}
                      >
                        長さの文字も入れる
                      </Check>
                    </>
                  )}
                </>
              )}
            </Section>

            <Section title="大きさ">
              <Row label="図の幅">
                <EditableNumber
                  label="図の幅" value={options.widthMm} min={20} max={1000} digits={1}
                  onChange={(widthMm) => setOptions({ widthMm })}
                />
                <span>mm</span>
              </Row>
              <Row label="文字">
                <EditableNumber
                  label="文字の大きさ" value={options.fontPt} min={4} max={40} digits={1}
                  onChange={(fontPt) => setOptions({ fontPt })}
                />
                <span>pt</span>
              </Row>
              <Row label="間隔">
                <EditableNumber
                  label="画像の間隔" value={options.gapMm} min={0} max={20} digits={1}
                  onChange={(gapMm) => setOptions({ gapMm })}
                />
                <span>mm</span>
              </Row>
              <Row label="1枚の画素数">
                <Choice
                  value={options.maxPx}
                  onChange={(maxPx) => setOptions({ maxPx })}
                  choices={[[null, '元のまま'], [1024, '1024'], [512, '512']]}
                />
              </Row>
            </Section>

            <Section title="保存">
              <Choice
                value={options.format}
                onChange={(format) => setOptions({ format })}
                choices={[['pdf', 'PDF'], ['tiff', 'TIFF'], ['png', 'PNG']]}
              />
              <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                {options.format === 'pdf'
                  ? '画像・文字・スケールバーが別々の部品になり、作図ソフトで動かしたり書き換えたりできます。'
                  : '全体が1枚の画像になります。'}
              </p>
              <Check checked={options.record} onChange={(record) => setOptions({ record })}>
                <span title={options.format === 'pdf' ? 'PDFの2ページ目に入ります' : 'ファイルの説明欄に入ります。画像には写りません'}>
                  作成条件（元ファイル名・Z・Min/Max）を
                  {options.format === 'pdf' ? '2ページ目に付ける' : 'ファイルの説明欄に記録する'}
                </span>
              </Check>
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={outputDir}
                  aria-label="保存先フォルダ"
                  onChange={(e) => setOutputDir(e.target.value)}
                  className={`${field} flex-1`}
                />
                <button
                  onClick={async () => {
                    const picked = await chooseFolder().catch(() => null);
                    if (picked?.path && !picked.cancelled) setOutputDir(picked.path);
                  }}
                  className="shrink-0 rounded bg-[var(--border)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-white transition"
                >
                  選択
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                <input
                  type="text"
                  value={baseName}
                  aria-label="ファイル名"
                  onChange={(e) => setBaseName(e.target.value)}
                  className={`${field} flex-1`}
                />
                {extension}
              </div>
              {nameProblem && <p className="mt-1 text-[10px] text-red-400">{nameProblem}</p>}
            </Section>
          </fieldset>

          <div className="border-t border-[var(--border)] p-3" aria-live="polite">
            {saveError && <p className="mb-2 text-xs text-red-400">{saveError}</p>}
            {saved && <p className="mb-2 break-all text-xs text-green-400">保存しました: {saved}</p>}
            {progress && (
              <div className="mb-2 text-xs">
                <div className="mb-1 flex justify-between gap-3">
                  <span>{progress.label}</span>
                  <span className="font-mono tabular-nums">{progress.percent}%</span>
                </div>
                <progress value={progress.percent} max={100} className="h-2 w-full accent-[var(--accent)]" />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={onClose}
                disabled={saving}
                className="rounded bg-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)] hover:text-white transition disabled:opacity-50"
              >
                閉じる
              </button>
              <button
                onClick={() => save(false)}
                disabled={saving || !request || !current || !!previewError || !preview || !!preview.problem
                  || !!nameProblem || !outputDir.trim()}
                title={joinPath(outputDir.trim(), baseName.trim() + extension)}
                className="rounded bg-[var(--accent)] px-4 py-2 text-xs text-white hover:opacity-90 transition disabled:opacity-50"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </div>
      {conflict && (
        <OverwriteConfirm
          conflict={conflict}
          busy={saving}
          onCancel={() => setConflict(null)}
          onConfirm={() => save(true)}
        />
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mt-2 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
      <span className="w-[4.5rem] shrink-0">{label}</span>
      {children}
    </div>
  );
}

function Check({ checked, onChange, children }: {
  checked: boolean; onChange: (checked: boolean) => void; children: ReactNode;
}) {
  return (
    <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-[var(--accent)]"
      />
      {children}
    </label>
  );
}

function Choice<T extends FigureOptions[keyof FigureOptions]>({ value, onChange, choices }: {
  value: T; onChange: (value: T) => void; choices: readonly (readonly [T, string])[];
}) {
  return (
    <div className="flex gap-1">
      {choices.map(([choice, text]) => (
        <button
          key={text}
          aria-pressed={choice === value}
          onClick={() => onChange(choice)}
          className={`rounded px-2 py-1 text-xs transition ${choice === value
            ? 'bg-[var(--accent)] text-white'
            : 'bg-[var(--border)] text-[var(--text-secondary)] hover:text-white'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
