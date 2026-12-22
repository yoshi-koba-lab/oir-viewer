import type { VolumeMemoryPlan } from './volumeMemory';

const BASE = '';

/**
 * Read a JSON response, turning every failure mode into a message that says what
 * actually went wrong.
 *
 * Calling res.json() directly is a trap: when the backend is not running, the
 * dev proxy answers with an empty-bodied 500 and the user sees
 * "Failed to execute 'json' on 'Response': Unexpected end of JSON input" —
 * which describes the parser, not the problem.
 */
/**
 * Message for a failed response, whatever its body turns out to be.
 * Also used by the binary endpoints, whose error bodies are JSON but whose
 * success bodies are not.
 */
export async function describeHttpError(res: Response, what: string): Promise<string> {
  let text = '';
  try { text = await res.text(); } catch { /* body already consumed or absent */ }

  // FastAPI errors carry {"error": ...} or {"detail": ...}; a dead backend
  // behind the dev proxy carries nothing at all.
  let detail = '';
  if (text) {
    try {
      const body = JSON.parse(text);
      // A request the backend's own checks refuse is described by a list.
      detail = body.error || (Array.isArray(body.detail)
        ? body.detail.map((item: { loc?: unknown[]; msg?: string }) => (
          `${item.loc?.slice(1).join('.') ?? ''} ${item.msg ?? ''}`)).join(' / ')
        : body.detail) || '';
    } catch {
      detail = text.slice(0, 200);
    }
  }
  if (!detail) {
    detail = res.status >= 500
      ? 'バックエンドに接続できません（サーバーが起動しているか確認してください）'
      : `HTTP ${res.status}`;
  }
  return `${what}: ${detail}`;
}

async function readJson<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(await describeHttpError(res, what));

  const text = await res.text();

  if (!text) throw new Error(`${what}: サーバーが空の応答を返しました`);
  try {
    return JSON.parse(text) as T;
  } catch {
    // Most likely index.html: the request fell through to the static handler,
    // i.e. this build's backend does not have that route.
    throw new Error(`${what}: サーバーの応答が JSON ではありません（API が古い可能性があります）`);
  }
}

/** GET a JSON endpoint with legible failures. */
async function getJson<T>(path: string, what: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`);
  } catch (e) {
    throw new Error(`${what}: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<T>(res, what);
}

/** POST JSON and read JSON back, with the same error handling. */
async function postJson<T>(path: string, body: unknown, what: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`${what}: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<T>(res, what);
}

// Type-only on purpose: this module has no runtime imports, and its tests load
// it without a TypeScript resolver.
import type { Orientation } from './orientation';

export interface ImageMetadata {
  id?: string;
  /** True when Open activated an already-loaded exact source instead of decoding a new tab. */
  reused?: boolean;
  filename: string;
  source_path: string;
  source_identity: string;
  source_revision: string;
  num_channels: number;
  num_z: number;
  num_t: number;
  width: number;
  height: number;
  pixel_size_x: number;
  pixel_size_y: number;
  pixel_size_z: number;
  channel_names: string[];
  channel_types: string[];  // "fluorescence" | "transmitted"
  channel_colors: number[][];  // [[R,G,B], ...] from file, empty array = use default
  // Display range recorded at acquisition, per channel, in pixel values.
  // Empty when the file carries none — then auto-contrast is used instead.
  channel_ranges?: number[][];
  bit_depth: number;
  // Non-fatal problem detected while opening (e.g. a split .oir missing chunks).
  warning?: string;
  /** Display orientation the backend currently applies; width/height already reflect it. */
  orientation?: Orientation;
  /** True when this is the app's own upload copy rather than a file the user keeps. */
  managed_copy?: boolean;
}

export interface ImageListItem {
  id: string;
  filename: string;
  source_path: string;
  source_identity: string;
  source_revision: string;
  num_channels: number;
  num_z: number;
  num_t: number;
  width: number;
  height: number;
  active: boolean;
  orientation?: Orientation;
  managed_copy?: boolean;
}

export interface ChannelData {
  channel: number;
  data_b64: string;
  auto_min: number;
  auto_max: number;
}

export interface AllChannelsResponse {
  width: number;
  height: number;
  channels: ChannelData[];
}

export interface HistogramData {
  counts: number[];
  bin_edges: number[];
  auto_min: number;
  auto_max: number;
}

export interface ProfileData {
  distances: number[];
  intensities: number[];
  distance_unit?: string;
}

export interface MeasureData {
  area_pixels: number;
  area_um2: number;
  mean: number;
  std: number;
  min: number;
  max: number;
}

export async function listImages(): Promise<ImageListItem[]> {
  return getJson<ImageListItem[]>('/api/images', '画像一覧の取得に失敗');
}

/**
 * Put the open images in this order. The backend refuses anything that is not
 * exactly the current id set, and replies with the list as it now stands.
 */
export async function reorderImages(ids: string[]): Promise<ImageListItem[]> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/images/order`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  } catch (e) {
    throw new Error(`タブの並べ替えに失敗: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<ImageListItem[]>(res, 'タブの並べ替えに失敗');
}

export async function activateImage(id: string): Promise<ImageMetadata> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/images/${id}/activate`, { method: 'POST' });
  } catch (e) {
    throw new Error(`画像の切り替えに失敗: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<ImageMetadata>(res, '画像の切り替えに失敗');
}

export async function closeImage(id: string): Promise<{ closed: string; active_id: string | null }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/images/${id}`, { method: 'DELETE' });
  } catch (e) {
    throw new Error(`画像を閉じられません: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson(res, '画像を閉じられません');
}

export async function uploadFile(file: File): Promise<ImageMetadata> {
  const form = new FormData();
  form.append('file', file);
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/upload`, { method: 'POST', body: form });
  } catch (e) {
    throw new Error(`ファイルの読み込みに失敗: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<ImageMetadata>(res, 'ファイルの読み込みに失敗');
}

export async function openFile(path: string): Promise<ImageMetadata> {
  return getJson<ImageMetadata>(`/api/open?path=${encodeURIComponent(path)}`, 'ファイルを開けません');
}

export async function fetchMetadata(id?: string): Promise<ImageMetadata> {
  const q = id ? `?id=${id}` : '';
  return getJson<ImageMetadata>(`/api/metadata${q}`, 'メタデータの取得に失敗');
}

export interface SavedChannelView {
  color: [number, number, number];
  min: number;
  max: number;
  visible: boolean;
}

export interface SavedImageView {
  channels: SavedChannelView[];
  currentZ: number;
  currentT: number;
  showMIP: boolean;
  /** Absent in records written before v1.5.19, which means the identity. */
  orientation?: Orientation;
}

export type ViewSettingsResponse =
  | { found: false; reason: 'none' | 'source_changed' }
  | {
      found: true;
      source_identity: string;
      source_revision: string;
      settings: SavedImageView;
    };

/** Read revision-bound display settings from the stable backend app directory. */
export async function fetchViewSettings(id: string): Promise<ViewSettingsResponse> {
  return getJson<ViewSettingsResponse>(
    `/api/images/${encodeURIComponent(id)}/view-settings`,
    '保存済み表示設定の取得に失敗',
  );
}

/** Persist one complete display snapshot; partial writes are never meaningful. */
export async function putViewSettings(
  id: string,
  settings: SavedImageView,
  clientSession: string,
  clientSequence: number,
): Promise<{ saved: boolean; source_revision: string }> {
  let res: Response;
  try {
    res = await fetch(`/api/images/${encodeURIComponent(id)}/view-settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...settings,
        client_session: clientSession,
        client_sequence: clientSequence,
      }),
      // The body is tiny. This gives a final slider edit a chance to complete
      // during a renderer unload instead of silently losing the last change.
      keepalive: true,
    });
  } catch (e) {
    throw new Error(`表示設定を保存できません: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson(res, '表示設定を保存できません');
}

/** Turn an image: every plane the backend serves from now on is oriented. */
export async function putOrientation(id: string, orientation: Orientation): Promise<ImageMetadata> {
  let res: Response;
  try {
    res = await fetch(`/api/images/${encodeURIComponent(id)}/orientation`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(orientation),
    });
  } catch (e) {
    throw new Error(`向きを変更できません: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson<ImageMetadata>(res, '向きを変更できません');
}

/**
 * Remove every saved revision for the image's authoritative source path.
 * The backend also puts the planes back in their stored orientation and
 * returns the metadata that now describes them.
 */
export async function deleteViewSettings(
  id: string,
): Promise<{ deleted: boolean; metadata?: ImageMetadata }> {
  let res: Response;
  try {
    res = await fetch(`/api/images/${encodeURIComponent(id)}/view-settings`, {
      method: 'DELETE',
    });
  } catch (e) {
    throw new Error(`表示設定をリセットできません: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  return readJson(res, '表示設定をリセットできません');
}

export interface FetchChannelsOpts {
  z: number;
  t: number;
  mip?: boolean;
  proj?: boolean;
  projMethod?: string;
  projZFrom?: number;
  projZTo?: number;
  id?: string;
}

export async function fetchAllChannels(opts: FetchChannelsOpts): Promise<AllChannelsResponse>;
export async function fetchAllChannels(z: number, t: number, mip: boolean, id?: string): Promise<AllChannelsResponse>;
export async function fetchAllChannels(
  zOrOpts: number | FetchChannelsOpts, t?: number, mip?: boolean, id?: string
): Promise<AllChannelsResponse> {
  let url: string;
  if (typeof zOrOpts === 'object') {
    const o = zOrOpts;
    const params = new URLSearchParams();
    params.set('z', String(o.z));
    params.set('t', String(o.t));
    if (o.mip) params.set('mip', 'true');
    if (o.proj) {
      params.set('proj', 'true');
      if (o.projMethod) params.set('proj_method', o.projMethod);
      if (o.projZFrom !== undefined) params.set('proj_z_from', String(o.projZFrom));
      if (o.projZTo !== undefined) params.set('proj_z_to', String(o.projZTo));
    }
    if (o.id) params.set('id', o.id);
    url = `${BASE}/api/image/all-channels?${params}`;
  } else {
    const idQ = id ? `&id=${id}` : '';
    url = `${BASE}/api/image/all-channels?z=${zOrOpts}&t=${t}&mip=${mip}${idQ}`;
  }
  return readJson<AllChannelsResponse>(await fetch(url), 'チャンネルデータの取得に失敗');
}

/** A channel decoded straight from the binary endpoint (no base64). */
export interface DecodedChannel {
  channel: number;
  data: Uint16Array;
  auto_min: number;
  auto_max: number;
}

export interface AllChannelsBinResponse {
  width: number;
  height: number;
  channels: DecodedChannel[];
}

function buildChannelParams(o: FetchChannelsOpts): URLSearchParams {
  const params = new URLSearchParams();
  params.set('z', String(o.z));
  params.set('t', String(o.t));
  if (o.mip) params.set('mip', 'true');
  if (o.proj) {
    params.set('proj', 'true');
    if (o.projMethod) params.set('proj_method', o.projMethod);
    if (o.projZFrom !== undefined) params.set('proj_z_from', String(o.projZFrom));
    if (o.projZTo !== undefined) params.set('proj_z_to', String(o.projZTo));
  }
  if (o.id) params.set('id', o.id);
  return params;
}

/**
 * Fetch all channels as a single binary buffer and decode without base64.
 * Layout (little-endian): u32 width, u32 height, u32 nc,
 * nc×(i32 min, i32 max), then nc×(width*height u16) pixel planes.
 * Pixel arrays are zero-copy views onto the response buffer.
 */
export async function fetchAllChannelsBin(opts: FetchChannelsOpts): Promise<AllChannelsBinResponse> {
  const res = await fetch(`${BASE}/api/image/all-channels-bin?${buildChannelParams(opts)}`);
  if (!res.ok) {
    throw new Error(await describeHttpError(res, 'チャンネルデータの取得に失敗'));
  }
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const width = dv.getUint32(0, true);
  const height = dv.getUint32(4, true);
  const nc = dv.getUint32(8, true);

  let off = 12;
  const levels: Array<[number, number]> = [];
  for (let c = 0; c < nc; c++) {
    levels.push([dv.getInt32(off, true), dv.getInt32(off + 4, true)]);
    off += 8;
  }

  const planeLen = width * height;
  const channels: DecodedChannel[] = [];
  for (let c = 0; c < nc; c++) {
    // off is always even (header 12 + nc*8, planes 2*planeLen) → valid Uint16 view
    const data = new Uint16Array(buf, off, planeLen);
    off += planeLen * 2;
    channels.push({ channel: c, data, auto_min: levels[c][0], auto_max: levels[c][1] });
  }
  return { width, height, channels };
}

/** One open image, small, for the views that show many images at once. */
export interface Overview {
  metadata: ImageMetadata;
  width: number;
  height: number;
  /** Auto Min/Max of the full-size plane, per channel. */
  levels: [number, number][];
  /** Largest raw value of the full-size plane, per channel. */
  maxima: number[];
  /** Raw values, averaged down to `width` x `height`. */
  planes: Uint16Array[];
}

export interface OverviewRequest {
  id: string;
  /** Longest side of the picture, in pixels. */
  size: number;
  mip: boolean;
  /** 0-based; ignored for a MIP. */
  z: number;
  t: number;
}

/** Layout: u32 header length, JSON header, then the u16 planes, little-endian. */
export async function fetchOverview(request: OverviewRequest): Promise<Overview> {
  const { id, size, mip, z, t } = request;
  const query = new URLSearchParams({
    size: String(size), mip: String(mip), z: String(z), t: String(t),
  });
  const what = '一覧用の画像を取得できません';
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/images/${encodeURIComponent(id)}/overview?${query}`);
  } catch (e) {
    throw new Error(`${what}: サーバーに到達できません（${e instanceof Error ? e.message : e}）`);
  }
  if (!res.ok) throw new Error(await describeHttpError(res, what));
  const body = await res.arrayBuffer();
  const headerLength = new DataView(body).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(body, 4, headerLength)));
  const length = header.width * header.height;
  return {
    metadata: header.image,
    width: header.width,
    height: header.height,
    levels: header.levels,
    maxima: header.maxima,
    planes: header.levels.map((_: unknown, c: number) => (
      new Uint16Array(body, 4 + headerLength + c * length * 2, length)
    )),
  };
}

export async function fetchHistogram(c: number, z: number, t: number): Promise<HistogramData> {
  return getJson<HistogramData>(`/api/histogram?c=${c}&z=${z}&t=${t}`, 'ヒストグラムの取得に失敗');
}

export async function fetchProfile(body: {
  id: string; c: number; z: number; t: number;
  x0: number; y0: number; x1: number; y1: number; width?: number;
}): Promise<ProfileData> {
  return postJson<ProfileData>('/api/roi/profile', body, 'プロファイルの取得に失敗');
}

export async function fetchMeasure(body: {
  id: string; c: number; z: number; t: number;
  roi_type: string; params: Record<string, unknown>;
}): Promise<MeasureData> {
  return postJson<MeasureData>('/api/roi/measure', body, 'ROI の測定に失敗');
}

export interface ChooseFolderResponse {
  path: string | null;
  cancelled: boolean;
}

export interface ChooseFilesResponse {
  paths: string[];
  cancelled: boolean;
  /** Browser fallback files; native Electron pickers return filesystem paths. */
  files?: File[];
}

export type PickedFileInput =
  | { kind: 'files'; files: File[] }
  | { kind: 'paths'; paths: string[] };

/** Normalize native and browser picker results before an open operation. */
export function pickedFileInput(response: ChooseFilesResponse): PickedFileInput | null {
  if (response.files?.length) return { kind: 'files', files: response.files };
  if (response.paths.length) return { kind: 'paths', paths: response.paths };
  return null;
}

/**
 * The desktop shell's file pickers, when running inside it (see desktop/preload.js).
 *
 * The packaged backend cannot open a dialog: PyInstaller makes `sys.executable`
 * the app itself, so its subprocess call launched a second backend and blocked
 * for 300 s — the Windows "Opening…" hang. Electron owns a real native dialog on
 * every platform, so ask it first and only fall back to the HTTP endpoint when
 * there is no shell (a plain browser in dev, or --no-webview).
 */
interface ElectronAPI {
  chooseFiles(): Promise<ChooseFilesResponse>;
  chooseFolder(): Promise<ChooseFolderResponse>;
  /** Where a dropped File lives on disk; '' when it is not backed by one. */
  pathForFile?(file: File): string;
  /** Menu items the page carries out. Returns how to stop listening. */
  onMenuCommand?(run: (command: string) => void): () => void;
}

function shell(): ElectronAPI | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: ElectronAPI }).electronAPI ?? null;
}

export const onMenuCommand = (run: (command: string) => void): (() => void) => (
  shell()?.onMenuCommand?.(run) ?? (() => {})
);

/** Whether dropped files can be opened where they are instead of as copies. */
export const canOpenInPlace = (): boolean => typeof shell()?.pathForFile === 'function';

export interface DroppedInput {
  /** Files with a place on disk, to be opened there. */
  paths: string[];
  /** Files known only by their contents, which can only be uploaded. */
  uploads: File[];
}

/** Separate dropped files the shell can locate from those it cannot. */
export function locateDroppedFiles(files: readonly File[]): DroppedInput {
  const pathForFile = shell()?.pathForFile;
  const result: DroppedInput = { paths: [], uploads: [] };
  for (const file of files) {
    const path = pathForFile ? pathForFile(file) : '';
    if (path) result.paths.push(path);
    else result.uploads.push(file);
  }
  return result;
}

export interface ResolvedDrop {
  files: string[];
  plates: string[];
  skipped: { name: string; reason: string }[];
}

/** Ask what a drop amounts to: images, plate folders, and what cannot be opened. */
export async function resolveDrop(paths: readonly string[]): Promise<ResolvedDrop> {
  return postJson<ResolvedDrop>('/api/drop/resolve', { paths }, 'ドロップした項目を確認できません');
}

const BROWSER_IMAGE_ACCEPT = [
  '.oir', '.oib', '.oif', '.tif', '.tiff', '.nd2', '.lif', '.czi',
].join(',');

/**
 * Browser-safe replacement for the native picker.
 *
 * A plain browser has no filesystem path that can be sent to `/api/open`.
 * Selecting a File object and uploading it through the existing `/api/upload`
 * route keeps the browser path safe (the backend receives a copy, never an
 * arbitrary path) and makes the Welcome/Open buttons useful in the trial
 * build.  The Electron branch above remains the native path picker.
 */
function chooseBrowserFiles(): Promise<ChooseFilesResponse> {
  if (typeof document === 'undefined') {
    return Promise.resolve({ paths: [], cancelled: true });
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = BROWSER_IMAGE_ACCEPT;
    input.style.display = 'none';
    document.body.appendChild(input);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve({ paths: [], files, cancelled: files.length === 0 });
    };
    const onFocus = () => {
      // Chromium does not consistently emit `cancel` for a dismissed file
      // chooser.  Once focus returns, an empty FileList is an unambiguous
      // cancellation; the timeout lets a real selection finish its change
      // event first.
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) finish([]);
      }, 0);
    };
    input.addEventListener('change', () => {
      finish(Array.from(input.files ?? []));
    }, { once: true });
    input.addEventListener('cancel', () => finish([]), { once: true });
    window.addEventListener('focus', onFocus, { once: true });
    input.click();
  });
}

/** Open the OS file picker and return the chosen image paths. */
export async function chooseFiles(): Promise<ChooseFilesResponse> {
  const api = shell();
  if (api) return api.chooseFiles();
  if (typeof document !== 'undefined') return chooseBrowserFiles();
  return getJson<ChooseFilesResponse>('/api/choose-files', 'ファイル選択ダイアログを開けません');
}

export async function chooseFolder(): Promise<ChooseFolderResponse> {
  const api = shell();
  if (api) return api.chooseFolder();
  return getJson<ChooseFolderResponse>('/api/choose-folder', 'フォルダ選択ダイアログを開けません');
}

/** A calibrated scale bar burned into every file of a 2D export. */
export interface SaveScalebarRequest {
  /** Physical length in µm. */
  um: number;
  color: [number, number, number];
  /** Multiplier on the figure-convention stroke/label size (1 = Plate PDF cell). */
  size: number;
  /** Left end and baseline as fractions of the output image; null = bottom-left. */
  pos: { fx: number; fy: number } | null;
}

export interface SaveRequest {
  output_dir: string;
  /** Stem to save under. Empty keeps each image's own filename. */
  basename?: string;
  /** Replace existing files. Omitted, a collision is refused and nothing written. */
  overwrite?: boolean;
  /** Exact target states returned by the overwrite confirmation. */
  expected_revisions?: Record<string, string>;
  image_ids: string[];
  channels: number[];
  channel_colors: number[][];
  channel_mins: number[];
  channel_maxs: number[];
  format: string;
  save_separate: boolean;
  save_merge: boolean;
  z_mode: 'current' | 'range' | 'projection';
  z_from: number;
  z_to: number;
  image_z_ranges: Record<string, [number, number]>;
  projection_method: 'max' | 'min' | 'avg';
  t_from: number;
  t_to: number;
  /** Burn a scale bar into every saved file; omitted or null saves bare pixels. */
  scalebar?: SaveScalebarRequest | null;
  current_z: number;
  current_t: number;
  bit_depth_output: string;
  /** Optional source-pixel rectangle; null means export the complete image. */
  crop?: { x: number; y: number; width: number; height: number } | null;
}

export interface ExportJobProgress {
  phase: string;
  completed: number;
  total: number;
  percent: number;
  label: string;
}

interface ExportJobStatus<T> extends ExportJobProgress {
  done: boolean;
  status_code: number;
  result: T | null;
  error: string;
  response?: {
    files?: string[]; count?: number; more?: number; output_dir?: string;
    revisions?: Record<string, string>; error?: string;
  } | null;
}

const waitForPoll = () => new Promise<void>((resolve) => window.setTimeout(resolve, 300));

async function runExportJob<T>(
  path: string,
  body: unknown,
  what: string,
  onProgress?: (progress: ExportJobProgress) => void,
): Promise<T> {
  const started = await postJson<{ job_id: string }>(path, body, `${what}の開始に失敗`);
  for (;;) {
    const status = await getJson<ExportJobStatus<T>>(
      `/api/export-jobs/${encodeURIComponent(started.job_id)}`,
      `${what}の進行状況を取得できません`,
    );
    onProgress?.({
      phase: status.phase,
      completed: status.completed,
      total: status.total,
      percent: status.percent,
      label: status.label,
    });
    if (status.done) {
      if (status.status_code >= 200 && status.status_code < 300 && status.result) {
        return status.result;
      }
      const failure = status.response ?? {};
      if (status.status_code === 409 && failure.count) {
        throw new OverwriteConflict(
          failure.files ?? [], failure.count, failure.more ?? 0,
          failure.output_dir ?? '', failure.revisions ?? {},
        );
      }
      throw new Error(failure.error || status.error || `${what}に失敗しました`);
    }
    await waitForPoll();
  }
}

export interface SaveResponse {
  saved: string[];
  output_dir: string;
}

/**
 * Files a save would have replaced. Thrown rather than returned, so a caller
 * that does not handle it cannot mistake a refusal for a completed save.
 */
export class OverwriteConflict extends Error {
  files: string[];
  count: number;
  more: number;
  outputDir: string;
  revisions: Record<string, string>;

  constructor(
    files: string[], count: number, more: number, outputDir: string,
    revisions: Record<string, string>,
  ) {
    super(`${count} 個のファイルが既にあります`);
    this.name = 'OverwriteConflict';
    this.files = files;
    this.count = count;
    this.more = more;
    this.outputDir = outputDir;
    this.revisions = revisions;
  }
}

/** Recognise the backend's "these already exist" refusal. Nothing was written. */
async function throwIfConflict(res: Response): Promise<void> {
  if (res.status !== 409) return;
  let body: {
    files?: string[]; count?: number; more?: number; output_dir?: string;
    revisions?: Record<string, string>;
  } = {};
  // Read a clone so a non-overwrite 409 can still be described by the normal
  // error path. Consuming `res` here used to erase the useful backend message.
  try { body = JSON.parse(await res.clone().text()); } catch { /* plain fallback below */ }
  if (body.count) {
    throw new OverwriteConflict(
      body.files ?? [], body.count, body.more ?? 0, body.output_dir ?? '',
      body.revisions ?? {},
    );
  }
  if ((body as { error?: string }).error) {
    throw new Error((body as { error: string }).error);
  }
}

export async function saveImages(
  req: SaveRequest,
  onProgress?: (progress: ExportJobProgress) => void,
): Promise<SaveResponse> {
  return runExportJob<SaveResponse>('/api/save/jobs', req, '保存', onProgress);
}

/* ---- Figure panels ---- */

/** One picture of a figure: a single channel, or several merged. */
export interface FigureCell {
  image_id: string;
  channels: { channel: number; color: [number, number, number]; min: number; max: number }[];
  /** Printed above the picture. */
  label?: string;
  scalebar: boolean;
}

/** A labelled grid of open images, filled row by row. */
export interface FigureRequest {
  cells: FigureCell[];
  columns: number;
  column_labels: string[];
  row_labels: string[];
  legend: { label: string; color: [number, number, number] }[];
  mip: boolean;
  /** 0-based; ignored for a MIP. */
  z: number;
  t: number;
  width_mm: number;
  font_pt: number;
  gap_mm: number;
  scalebar: {
    um: number;
    color: [number, number, number];
    text: boolean;
    pos: { fx: number; fy: number } | null;
  } | null;
  /** Longest side of each picture; null keeps every pixel. */
  max_px: 512 | 1024 | null;
  format: 'pdf' | 'tiff' | 'png';
  channel_labels: string[];
  image_labels: Record<string, string>;
}

export interface FigurePreview {
  png_b64: string;
  width_mm: number;
  height_mm: number;
  /** Size of the figure as a TIFF or PNG. */
  width_px: number;
  height_px: number;
  dpi: number;
  /** Why it cannot be saved like this; '' when it can. */
  problem: string;
}

export function previewFigure(request: FigureRequest, previewWidth: number): Promise<FigurePreview> {
  return postJson<FigurePreview>(
    '/api/figure/preview', { ...request, preview_width: previewWidth }, '図のプレビューを作れません',
  );
}

export function saveFigure(
  request: FigureRequest & {
    output_dir: string;
    basename: string;
    /** Note source files, planes and ranges in the file. */
    record: boolean;
    overwrite: boolean;
    expected_revisions: Record<string, string>;
  },
  onProgress?: (progress: ExportJobProgress) => void,
): Promise<SaveResponse> {
  return runExportJob<SaveResponse>('/api/figure/jobs', request, '図の保存', onProgress);
}

export interface ProjectionRequest {
  image_ids: string[];
  method: string;
  z_from: number;
  z_to: number;
  t: number;
  output_dir: string;
  /** Exact stem to save under for one image. A batch keeps each source name. */
  filename?: string;
  /** Replace an existing projection after explicit confirmation. */
  overwrite?: boolean;
  expected_revisions?: Record<string, string>;
  /** Optional source-pixel rectangle applied to the projected plane. */
  crop?: { x: number; y: number; width: number; height: number } | null;
}

export interface ProjectionResultItem {
  id: string;
  source_image_id: string;
  path: string;
  filename: string;
  metadata: ImageMetadata;
}

export async function applyProjection(
  req: ProjectionRequest,
  onProgress?: (progress: ExportJobProgress) => void,
): Promise<{ results: ProjectionResultItem[] }> {
  return runExportJob<{ results: ProjectionResultItem[] }>(
    '/api/projection/jobs', req, 'Z投影の保存', onProgress,
  );
}

export function decodeUint16(b64: string, width: number, height: number): Uint16Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Uint16Array(bytes.buffer, 0, width * height);
}

/* ---- Saving already-rendered frames (3D view) ---- */

export interface RenderImagePayload {
  name: string;      // filename suffix, e.g. "merge" or a channel name
  width: number;
  height: number;
  data_b64: string;  // raw RGBA8, row-major, top row first
}

export interface SaveRenderRequest {
  /** Replace existing files instead of refusing. */
  overwrite?: boolean;
  /** Exact target states returned by the overwrite confirmation. */
  expected_revisions?: Record<string, string>;
  output_dir: string;
  basename: string;
  format: 'png' | 'tiff';
  images: RenderImagePayload[];
}

export async function saveRender(req: SaveRenderRequest): Promise<SaveResponse> {
  const res = await fetch('/api/save-render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  await throwIfConflict(res);
  return readJson<SaveResponse>(res, '画像の保存に失敗');
}

/* ---- Volume data for 3D rendering ---- */

export interface VolumeChannel {
  channel: number;
  data_b64: string;
  auto_min: number;
  auto_max: number;
}

export interface VolumeResponse {
  num_channels: number;
  num_z: number;
  height: number;
  width: number;
  original_shape: number[];  // [C, Z, H, W]
  channels: VolumeChannel[];
}

export async function fetchVolume(t: number = 0, id?: string, maxDim: number = 256): Promise<VolumeResponse> {
  const params = new URLSearchParams({ t: String(t), max_dim: String(maxDim) });
  if (id) params.set('id', id);
  return readJson<VolumeResponse>(await fetch(`${BASE}/api/volume?${params}`), 'ボリュームの取得に失敗');
}

export interface VolumeBinResponse {
  numChannels: number;
  numZ: number;
  height: number;
  width: number;
  originalShape: [number, number, number, number]; // [C, Z, H, W]
  channels: Array<{ data: Uint8Array; autoMin: number; autoMax: number }>;
}

/** A different multi-gigabyte operation invalidated the measured RAM phase. */
export class VolumeMemoryEpochChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VolumeMemoryEpochChangedError';
  }
}

interface RawVolumeMemoryPlan {
  plan_key: string;
  memory_epoch: number;
  source_bytes: number;
  source_resident_bytes: number;
  source_increment_bytes: number;
  num_t: number;
  num_channels: number;
  num_z: number;
  height: number;
  width: number;
  original_shape: [number, number, number, number];
  texture_bytes: number;
  wire_bytes: number;
  server_stage_bytes: number;
  plane_work_bytes: number;
}

/** Exact shape and allocation plan used by the subsequent binary endpoint. */
export async function fetchVolumeMemoryPlan(
  t: number,
  id: string,
  maxDim: number,
  maxCh = 4,
): Promise<VolumeMemoryPlan> {
  const params = new URLSearchParams({
    t: String(t), id, max_dim: String(maxDim), max_ch: String(maxCh),
  });
  const raw = await getJson<RawVolumeMemoryPlan>(
    `/api/volume-plan?${params}`,
    '3D表示のメモリ計算に失敗',
  );
  const shape = Array.isArray(raw.original_shape) ? raw.original_shape : [];
  const positive = [
    raw.source_bytes, raw.num_t, raw.num_channels, raw.num_z, raw.height, raw.width,
    raw.texture_bytes, raw.wire_bytes, ...shape,
  ];
  const nonnegative = [
    raw.source_resident_bytes, raw.source_increment_bytes,
    raw.server_stage_bytes, raw.plane_work_bytes,
  ];
  const outputVoxels = raw.num_channels * raw.num_z * raw.height * raw.width;
  const sourceBytes = shape.length === 4
    ? shape.reduce((product, value) => product * value, 2 * raw.num_t) : 0;
  const planKeyMatch = /^([0-9]+):([0-9a-f]{64})$/i.exec(raw.plan_key);
  if (!planKeyMatch
      || !Number.isSafeInteger(raw.memory_epoch) || raw.memory_epoch < 0
      || Number(planKeyMatch[1]) !== raw.memory_epoch
      || shape.length !== 4
      || positive.some((value) => !Number.isSafeInteger(value) || value <= 0)
      || nonnegative.some((value) => !Number.isSafeInteger(value) || value < 0)
      || raw.num_channels > Math.min(4, maxCh)
      || shape[0] < raw.num_channels
      || !Number.isSafeInteger(outputVoxels) || outputVoxels !== raw.texture_bytes
      || !Number.isSafeInteger(sourceBytes) || sourceBytes !== raw.source_bytes
      || raw.source_resident_bytes > raw.source_bytes
      || raw.source_increment_bytes !== raw.source_bytes - raw.source_resident_bytes
      || raw.wire_bytes !== 32 + 8 * raw.num_channels + raw.texture_bytes) {
    throw new Error('3D表示のメモリ計算に失敗: サーバーの計画値が自己矛盾しています');
  }
  return {
    planKey: raw.plan_key,
    memoryEpoch: raw.memory_epoch,
    sourceBytes: raw.source_bytes,
    sourceResidentBytes: raw.source_resident_bytes,
    sourceIncrementBytes: raw.source_increment_bytes,
    numT: raw.num_t,
    numChannels: raw.num_channels,
    numZ: raw.num_z,
    height: raw.height,
    width: raw.width,
    originalShape: raw.original_shape,
    textureBytes: raw.texture_bytes,
    wireBytes: raw.wire_bytes,
    serverStageBytes: raw.server_stage_bytes,
    planeWorkBytes: raw.plane_work_bytes,
  };
}

/**
 * Fetch the 3D volume as one binary blob. The JSON/base64 route inflates the
 * payload by a third and has to be parsed as a single huge string, which fails
 * outright near a gigabyte — i.e. exactly at full resolution.
 * `maxDim <= 0` asks for the original size; `maxCh` caps how many channels are
 * transferred, since the renderer only samples four.
 */
export async function fetchVolumeBin(
  t: number,
  id: string | undefined,
  maxDim: number,
  maxCh: number,
  planKey: string,
  signal?: AbortSignal,
): Promise<VolumeBinResponse> {
  const params = new URLSearchParams({ t: String(t), max_dim: String(maxDim), max_ch: String(maxCh) });
  if (id) params.set('id', id);
  params.set('plan_key', planKey);
  const res = await fetch(`${BASE}/api/volume-bin?${params}`, { signal });
  if (!res.ok) {
    if (res.status === 409) {
      try {
        const body = await res.clone().json() as { reason?: string; error?: string };
        if (body.reason === 'memory_epoch_changed') {
          throw new VolumeMemoryEpochChangedError(
            body.error || '3D表示中に別の大きな読込が行われたため、メモリを再計算します',
          );
        }
      } catch (error) {
        if (error instanceof VolumeMemoryEpochChangedError) throw error;
        // Malformed 409 bodies are handled by the common HTTP error below.
      }
    }
    throw new Error(await describeHttpError(res, 'ボリュームの取得に失敗'));
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 32) {
    throw new Error('ボリュームの取得に失敗: 応答ヘッダーが途中で切れています');
  }
  const dv = new DataView(buf);
  const numChannels = dv.getUint32(0, true);
  const numZ = dv.getUint32(4, true);
  const height = dv.getUint32(8, true);
  const width = dv.getUint32(12, true);
  const originalShape: [number, number, number, number] = [
    dv.getUint32(16, true), dv.getUint32(20, true), dv.getUint32(24, true), dv.getUint32(28, true),
  ];

  const dimensions = [numZ, height, width, ...originalShape];
  const planeLen = numZ * height * width;
  const expectedBytes = 32 + 8 * numChannels + numChannels * planeLen;
  if (numChannels < 1 || numChannels > Math.min(4, maxCh)
      || dimensions.some((value) => !Number.isInteger(value) || value <= 0)
      || !Number.isSafeInteger(planeLen)
      || !Number.isSafeInteger(expectedBytes)
      || expectedBytes !== buf.byteLength) {
    throw new Error(
      `ボリュームの取得に失敗: 応答サイズまたは形状が一致しません `
      + `(${numChannels}ch, ${width}x${height}x${numZ}, ${buf.byteLength} bytes)`,
    );
  }

  let off = 32;
  const levels: Array<[number, number]> = [];
  for (let c = 0; c < numChannels; c++) {
    levels.push([dv.getInt32(off, true), dv.getInt32(off + 4, true)]);
    off += 8;
  }

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push({
      data: new Uint8Array(buf, off, planeLen),
      autoMin: levels[c][0],
      autoMax: levels[c][1],
    });
    off += planeLen;
  }
  return { numChannels, numZ, height, width, originalShape, channels };
}

/** Decode base64 to Uint8Array for 3D volume (backend sends uint8). */
export function decodeUint8Volume(b64: string, totalVoxels: number): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.slice(0, totalVoxels);
}

export interface UpdateCheck {
  update_available: boolean;
  latest: string | null;
  url: string;
  /** False when the check could not reach GitHub at all — offline, proxy, rate limit. */
  checked: boolean;
}

/**
 * Ask whether a newer release exists. Never throws: an update check that
 * interrupts the user to say it could not run is worse than one that says
 * nothing, so a failure is reported as "no update".
 */
export async function checkForUpdate(current: string): Promise<UpdateCheck> {
  try {
    return await getJson<UpdateCheck>(
      `/api/update-check?current=${encodeURIComponent(current)}`,
      'アップデート確認',
    );
  } catch {
    return { update_available: false, latest: null, url: '', checked: false };
  }
}

export interface PlateWell {
  well_id: string;
  row: number;
  col: number;
  enabled: boolean;
  tiles: number;
  tile_grid: string;
  /** null when the microscope's stitched file for this well is not on disk. */
  stitch_path: string | null;
  /** Opaque backend tokens for matching the exact file and split OIR chunks. */
  stitch_identity: string;
  stitch_revision: string;
  stitch_bytes: number;
  chunk_count: number;
  /** Set when the well label and the stage coordinates disagree. */
  position_warning: string;
}

export interface PlateScan {
  name: string;
  rows: number;
  cols: number;
  source: string;
  matl_sha256: string;
  warnings: string[];
  wells: PlateWell[];
}

/** Volume resolutions for plate export. 0 = source resolution, no downscale. */
export const PLATE_XY_CHOICES: { key: string; label: string; maxXy: number }[] = [
  { key: 'low', label: 'Low (128)', maxXy: 128 },
  { key: 'medium', label: 'Medium (256)', maxXy: 256 },
  { key: 'high', label: 'High (512)', maxXy: 512 },
  { key: 'ultra', label: 'Ultra (1024)', maxXy: 1024 },
  { key: 'max', label: 'Max (原寸)', maxXy: 0 },
];

/** Raster size of one well in the PDF. The page grows with it rather than upscaling. */
export const PDF_CELL_CHOICES: { key: string; label: string; px: number }[] = [
  { key: 'draft', label: 'Draft (300px)', px: 300 },
  { key: 'normal', label: 'Normal (600px)', px: 600 },
  { key: 'high', label: 'High (1200px)', px: 1200 },
  { key: 'max', label: 'Max (2000px)', px: 2000 },
];

/** Read a MATL acquisition folder (or its .omp2info) into a plate manifest. */
export async function scanPlate(path: string): Promise<PlateScan> {
  return getJson<PlateScan>(
    `/api/plate/scan?path=${encodeURIComponent(path)}`,
    'プレート情報を読めません',
  );
}

export interface PlateVolumeRequest {
  path: string;
  source_identity: string;
  source_revision: string;
  channels: number[];
  /** [[min, max], ...] aligned with `channels`. Required: never auto-stretched. */
  levels: [number, number][];
  t?: number;
  /** Max XY; 0 for the source resolution. */
  max_xy?: number;
  /** The orientation the tab shows this well with; absent means stored order. */
  orientation?: Orientation;
}

/** One well's volume as the binary layout plateRender.parseVolume expects. */
/** The decoded X-Plate-Volume header: what the backend actually produced. */
export interface PlateVolumeInfo {
  channels: number[];
  /** [z, h, w] of the returned volume. */
  out: [number, number, number];
  /** The XY cap applied; 0 means the source resolution. */
  max_xy: number;
  /** [n_c, n_z, h, w] of the source, before any downscale. */
  source: [number, number, number, number];
  bytes: number;
  /** µm per voxel [x, y, z]; a zero means the file did not record it. */
  voxel: [number, number, number];
  source_identity: string;
  source_revision: string;
  /** 0-based time point actually read. */
  t: number;
  /** The orientation the backend applied (identity when it echoes none). */
  orientation?: Orientation;
  levels: [number, number][];
}

export interface PlateVolume {
  data: ArrayBuffer;
  info: PlateVolumeInfo;
}

export async function fetchPlateVolume(
  req: PlateVolumeRequest,
  signal?: AbortSignal,
): Promise<PlateVolume> {
  let res: Response;
  try {
    res = await fetch('/api/plate/volume-bin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    });
  } catch (e) {
    // An abort is the caller's own doing; let it through as itself so the export
    // can tell "the user stopped this" from "the read failed".
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    // Otherwise this is the backend dying mid-run, which bare fetch reports as
    // "Failed to fetch" — the one message in this file that says nothing.
    throw new Error(
      'ウェルの読み込みに失敗: バックエンドに接続できません。'
      + 'アプリを再起動してください。',
    );
  }
  if (!res.ok) throw new Error(await describeHttpError(res, 'ウェルの読み込みに失敗'));
  let info: PlateVolumeInfo;
  try {
    const raw = res.headers.get('X-Plate-Volume');
    if (!raw) throw new Error('missing header');
    info = JSON.parse(raw) as PlateVolumeInfo;
  } catch (e) {
    throw new Error(
      `ウェルの検証情報を読めません。形状を推測した PDF は作成しません（${
        e instanceof Error ? e.message : String(e)}）。`,
    );
  }
  const data = await res.arrayBuffer();
  if (data.byteLength < 32) {
    throw new Error('ウェルのバイナリが短すぎます。PDF は作成しません。');
  }
  const view = new DataView(data);
  const head = Array.from({ length: 8 }, (_, i) => view.getUint32(i * 4, true));
  const [nc, nz, h, w, srcC, srcZ, srcH, srcW] = head;
  const expectedBytes = 32 + nc * 8 + nc * nz * h * w;
  const requestedMax = (req.max_xy ?? 128) <= 0 ? 0 : Math.max(32, req.max_xy ?? 128);
  const sameNumbers = (a: unknown, b: number[]) => (
    Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i])
  );
  const requestedLevels = req.levels.map(([lo, hi]) => [lo, hi]);
  // Validate untrusted dimensions before using `nc` as an allocation length.
  // A corrupt header containing 0xffffffff must fail here, not ask JS for a
  // multi-billion-entry array and crash the renderer before the error appears.
  const basicHeaderValid = req.channels.length > 0 && req.channels.length <= 4
    && nc === req.channels.length
    && nc > 0 && nz > 0 && h > 0 && w > 0
    && srcC > 0 && srcZ > 0 && srcH > 0 && srcW > 0
    && Number.isSafeInteger(expectedBytes)
    && data.byteLength >= 32 + nc * 8
    && expectedBytes === data.byteLength;
  if (!basicHeaderValid) {
    throw new Error('ウェルのバイナリ寸法が不正です。PDF は作成しません。');
  }
  const binaryLevels = Array.from({ length: nc }, (_, i) => [
    view.getInt32(32 + i * 8, true), view.getInt32(36 + i * 8, true),
  ]);
  const sameLevels = (a: unknown, b: number[][]) => (
    Array.isArray(a) && a.length === b.length
    && a.every((pair, i) => sameNumbers(pair, b[i]))
  );
  const valid = info.bytes === data.byteLength
    && sameNumbers(info.out, [nz, h, w])
    && sameNumbers(info.source, [srcC, srcZ, srcH, srcW])
    && sameNumbers(info.channels, req.channels)
    && req.channels.every((c) => Number.isInteger(c) && c >= 0 && c < srcC)
    && info.max_xy === requestedMax
    && info.source_identity === req.source_identity
    && info.source_revision === req.source_revision
    && info.t === (req.t ?? 0)
    && (info.orientation?.rotation ?? 0) === (req.orientation?.rotation ?? 0)
    && (info.orientation?.flipH ?? false) === (req.orientation?.flipH ?? false)
    && (info.orientation?.flipV ?? false) === (req.orientation?.flipV ?? false)
    && sameLevels(info.levels, requestedLevels)
    && sameLevels(binaryLevels, requestedLevels.map(
      ([lo, hi]) => [Math.trunc(lo), Math.trunc(hi)],
    ))
    && Array.isArray(info.voxel) && info.voxel.length === 3
    && info.voxel.every((v) => Number.isFinite(v) && v > 0);
  if (!valid) {
    throw new Error('ウェルの画素・チャンネル・解像度・voxel size の検証が一致しません。PDF は作成しません。');
  }
  return { data, info };
}

export interface PlatePdfResult {
  path: string;
  wells: number;
  bytes: number;
}

export interface PlatePdfTargetResult {
  path: string;
  /** Resolved stem. Empty input is replaced with the timestamped name once. */
  filename: string;
  /** Existing file revision, or the identity of its currently empty directory. */
  revision: string;
}

export async function checkPlatePdfTarget(body: {
  plate_name: string;
  output_dir: string;
  filename?: string;
}): Promise<PlatePdfTargetResult> {
  const res = await fetch('/api/plate/pdf/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  await throwIfConflict(res);
  return readJson<PlatePdfTargetResult>(res, 'PDF ファイル名の確認に失敗');
}

export async function composePlatePdf(body: {
  plate_name: string;
  rows: number;
  cols: number;
  frames: {
    well_id: string; row: number; col: number; png_b64: string;
    source_path: string; source_identity: string; source_revision: string;
    /** Lines printed over the top-left of this well's image. */
    caption?: string[];
  }[];
  /**
   * Why each empty cell is empty: 'disabled', 'excluded' (imaged but not
   * selected) or 'missing' (imaged but no stitched file). A well_id that is
   * absent was never imaged. Consulted only for cells with no frame.
   */
  well_states: Record<string, string>;
  /** Pack only rendered wells, omitting every empty plate position. */
  hide_empty_wells?: boolean;
  cell_px: number;
  output_dir: string;
  footer: string;
  /** File to write, without extension. Empty uses the plate name + a timestamp. */
  filename?: string;
  /** Replace an existing PDF instead of refusing. */
  overwrite?: boolean;
  /** Identity of the exact PDF version whose replacement was approved. */
  expected_revision?: string;
  /** Conditions table, written as a second page of the same PDF. */
  table_headers?: string[];
  table_rows?: string[][];
}): Promise<PlatePdfResult> {
  const res = await fetch('/api/plate/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  await throwIfConflict(res);
  return readJson<PlatePdfResult>(res, 'PDF の作成に失敗');
}
