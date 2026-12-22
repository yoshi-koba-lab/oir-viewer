import type { ImageMetadata, Overview } from './api';

/** Rules of the overview of all open images, separate from its components. */

/** What the images seen so far ask of the controls they share. */
export interface Seen {
  /** Largest raw value per channel, for the slider tracks. */
  maxima: readonly number[];
  /** The image with the most channels: it names those the tab on display lacks. */
  widest: ImageMetadata | null;
}

/** `seen` with one more image. It only widens, so no track jumps under the pointer. */
export function widenSeen(
  seen: Seen, { maxima, metadata }: Pick<Overview, 'maxima' | 'metadata'>,
): Seen {
  const wider = metadata.num_channels > (seen.widest?.num_channels ?? 0);
  if (!wider && maxima.every((value, c) => value <= (seen.maxima[c] ?? -1))) return seen;
  return {
    maxima: Array.from(
      { length: Math.max(seen.maxima.length, maxima.length) },
      (_, c) => Math.max(seen.maxima[c] ?? 0, maxima[c] ?? 0),
    ),
    widest: wider ? metadata : seen.widest,
  };
}

/** A layout that keeps tiles large while showing every image if it reasonably can. */
export function autoColumns(count: number): number {
  if (count <= 2) return Math.max(1, count);
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  if (count <= 16) return 4;
  return 5;
}

/** Side of the blocks of image pixels to average for a tile of `tilePx` on this screen. */
export function blockSize(imagePx: number, tilePx: number, devicePixelRatio: number): number {
  return Math.max(1, Math.min(16, Math.floor(imagePx / Math.max(1, tilePx * devicePixelRatio))));
}

/**
 * One window per channel that clips no image more than its own Auto would: the
 * lowest Min and the highest Max among the images that have the channel.
 */
export function commonWindows(levels: readonly (readonly [number, number][])[]): [number, number][] {
  const channels = Math.max(0, ...levels.map((image) => image.length));
  return Array.from({ length: channels }, (_, c) => {
    const windows = levels.flatMap((image) => (image[c] ? [image[c]] : []));
    return [Math.min(...windows.map(([low]) => low)), Math.max(...windows.map(([, high]) => high))];
  });
}

/** Selection after clicking `id`; with Shift, everything from `anchor` to it. */
export function clickSelection(
  ids: readonly string[],
  selected: ReadonlySet<string>,
  id: string,
  anchor: string | null,
  shift: boolean,
): Set<string> {
  const next = new Set(selected);
  const from = anchor === null ? -1 : ids.indexOf(anchor);
  const to = ids.indexOf(id);
  if (shift && from >= 0 && to >= 0) {
    for (const between of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(between);
  } else if (!next.delete(id)) {
    next.add(id);
  }
  return next;
}
