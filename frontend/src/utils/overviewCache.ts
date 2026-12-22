import { fetchOverview, type ImageListItem, type Overview, type OverviewRequest } from './api';
import { normalizeOrientation } from './orientation';

/**
 * Overview pictures: a bounded store, and a queue that only does wanted work.
 *
 * Dragging the Z slider over a page of images asks for hundreds of pictures of
 * which only the last page is ever looked at. A request that nobody wants any
 * more is therefore dropped while it is still waiting.
 */

const MAX_BYTES = 512 * 1024 * 1024; // about 50 images of 1024 x 1024 with five channels
const MAX_PARALLEL = 3;

/**
 * Longest side of a picture. Images up to this size come whole, and only so does
 * a tile show the brightness of the image: see `compositeBlocks`.
 */
const SIZE = 1024;

export type OverviewPlane = Omit<OverviewRequest, 'id' | 'size'>;

interface Job {
  key: string;
  request: OverviewRequest;
  wanted: number;
  started: boolean;
  promise: Promise<Overview>;
  resolve: (overview: Overview) => void;
  reject: (reason: unknown) => void;
}

const cache = new Map<string, Overview>(); // insertion order = least recently used first
let cachedBytes = 0;
const jobs = new Map<string, Job>();
const queue: Job[] = [];
let running = 0;

function bytesOf(overview: Overview): number {
  return overview.planes.reduce((sum, plane) => sum + plane.byteLength, 0);
}

/** The request for one image: positions beyond its own stack use its last plane. */
export function overviewRequest(
  item: Pick<ImageListItem, 'id' | 'num_z' | 'num_t'>,
  plane: OverviewPlane,
): OverviewRequest {
  return {
    id: item.id,
    size: SIZE,
    mip: plane.mip,
    z: plane.mip ? 0 : Math.max(0, Math.min(plane.z, item.num_z - 1)),
    t: Math.max(0, Math.min(plane.t, item.num_t - 1)),
  };
}

/** Everything that decides the pixels, so a turned or changed image is a new key. */
export function overviewKey(
  item: Pick<ImageListItem, 'id' | 'source_revision' | 'orientation'>,
  request: OverviewRequest,
): string {
  const turned = normalizeOrientation(item.orientation);
  return [
    item.id, item.source_revision, turned.rotation, turned.flipH, turned.flipV,
    request.mip ? 'mip' : request.z, request.t,
  ].join('|');
}

function startNext(): void {
  while (running < MAX_PARALLEL && queue.length > 0) {
    const job = queue.shift()!;
    job.started = true;
    running += 1;
    fetchOverview(job.request).then(
      (overview) => {
        // Forgotten while on its way: the caller gets it, the store does not.
        if (jobs.get(job.key) === job) {
          cache.set(job.key, overview);
          cachedBytes += bytesOf(overview);
          for (const [key, oldest] of cache) {
            if (cachedBytes <= MAX_BYTES || cache.size === 1) break;
            cache.delete(key);
            cachedBytes -= bytesOf(oldest);
          }
        }
        job.resolve(overview);
      },
      job.reject,
    ).finally(() => {
      if (jobs.get(job.key) === job) jobs.delete(job.key);
      running -= 1;
      startNext();
    });
  }
}

/**
 * Ask for a picture. Call `release` when it is no longer needed: a request still
 * waiting is then dropped and its promise rejects.
 */
export function requestOverview(
  key: string,
  request: OverviewRequest,
): { promise: Promise<Overview>; release: () => void } {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return { promise: Promise.resolve(hit), release: () => undefined };
  }
  let job = jobs.get(key);
  if (!job) {
    let resolve!: Job['resolve'];
    let reject!: Job['reject'];
    const promise = new Promise<Overview>((yes, no) => { resolve = yes; reject = no; });
    job = { key, request, wanted: 0, started: false, promise, resolve, reject };
    jobs.set(key, job);
    queue.push(job);
  }
  const mine = job;
  mine.wanted += 1;
  startNext();
  let released = false;
  return {
    promise: mine.promise,
    release: () => {
      if (released) return;
      released = true;
      mine.wanted -= 1;
      if (mine.wanted > 0 || mine.started) return;
      queue.splice(queue.indexOf(mine), 1);
      jobs.delete(mine.key);
      mine.reject(new Error('一覧用の画像の取得を取り消しました'));
    },
  };
}

/** Drop every picture of an image that was closed. */
export function clearOverviews(id: string): void {
  for (const [key, overview] of cache) {
    if (!key.startsWith(`${id}|`)) continue;
    cache.delete(key);
    cachedBytes -= bytesOf(overview);
  }
  // A picture still on its way must not be stored for an image that is gone.
  for (const key of jobs.keys()) if (key.startsWith(`${id}|`)) jobs.delete(key);
}
