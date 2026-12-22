import type { FigureCell, FigureRequest } from './api';
import { niceScaleLength } from './scalebar';

/**
 * Turns the choices made in the figure dialog into the grid the backend draws.
 *
 * The backend knows only pictures and labels in rows and columns. Which of them
 * are channels and which are images is decided here, once, for the preview and
 * for the file alike.
 */

/** Channels side by side, channels one below the other, or merged images only. */
export type FigureArrangement = 'across' | 'down' | 'merge';

export interface FigureChannelLook {
  visible: boolean;
  color: [number, number, number];
  min: number;
  max: number;
}

export interface FigureImage {
  id: string;
  label: string;
  /** How this image shows each of its channels. */
  look: readonly FigureChannelLook[];
}

export interface FigurePanels {
  arrangement: FigureArrangement;
  /** Channels shown on their own, by index. */
  single: ReadonlySet<number>;
  merge: boolean;
  /** Single channels in gray instead of their color. */
  gray: boolean;
  /** Pictures per row when only merged images are shown. */
  perRow: number;
  /** One bar per image, or one in every picture. */
  bar: 'none' | 'image' | 'all';
  legend: boolean;
  channelLabels: readonly string[];
  mergeLabel: string;
}

export type FigureGrid = Pick<
  FigureRequest, 'cells' | 'columns' | 'column_labels' | 'row_labels' | 'legend'
>;

const WHITE: [number, number, number] = [255, 255, 255];

/** The grid, or in words why there is none. */
export function figureGrid(
  images: readonly FigureImage[],
  panels: FigurePanels,
): FigureGrid | { problem: string } {
  if (images.length === 0) return { problem: '図に入れる画像がありません。' };
  const mergeOnly = panels.arrangement === 'merge';
  const shown = (image: FigureImage) => image.look.flatMap((look, channel) => (
    look.visible ? [{ channel, color: look.color, min: look.min, max: look.max }] : []));
  const merged = mergeOnly || panels.merge;
  if (merged && images.some((image) => shown(image).length === 0)) {
    return { problem: '表示中のチャンネルがないため、Mergeを作れません。' };
  }

  const singles = mergeOnly ? [] : [...panels.single].sort((a, b) => a - b);
  const kinds: { label: string; layers: (image: FigureImage) => FigureCell['channels'] }[] = [
    ...singles.map((channel) => ({
      label: panels.channelLabels[channel] ?? '',
      layers: ({ look }: FigureImage) => [{
        channel,
        color: panels.gray ? WHITE : look[channel].color,
        min: look[channel].min,
        max: look[channel].max,
      }],
    })),
    ...(merged ? [{ label: panels.mergeLabel, layers: shown }] : []),
  ];
  if (kinds.length === 0) return { problem: '表示するチャンネルを1つ以上選んでください。' };

  const legend: FigureGrid['legend'] = [];
  if (panels.legend) {
    // The legend speaks for every merged image, so they must agree on the colors.
    const colors = images.map((image) => (
      shown(image).map(({ channel, color }) => [channel, ...color].join()).join(';')));
    if (new Set(colors).size > 1) {
      return { problem: '表示中のチャンネルか色が画像ごとに違うため、共通の凡例は付けられません。' };
    }
    for (const { channel, color } of shown(images[0])) {
      legend.push({ label: panels.channelLabels[channel] ?? '', color });
    }
  }

  const cell = (image: FigureImage, kind: number): FigureCell => ({
    image_id: image.id,
    channels: kinds[kind].layers(image),
    // Once per image is enough: every panel of a row has the same magnification.
    scalebar: panels.bar === 'all' || (panels.bar === 'image' && kind === kinds.length - 1),
  });
  if (mergeOnly) {
    return {
      cells: images.map((image) => ({ ...cell(image, 0), label: image.label })),
      columns: Math.min(panels.perRow, images.length),
      column_labels: [],
      row_labels: [],
      legend,
    };
  }
  const across = panels.arrangement === 'across';
  const imageLabels = images.map((image) => image.label);
  const kindLabels = kinds.map((kind) => kind.label);
  return {
    cells: across
      ? images.flatMap((image) => kinds.map((_, kind) => cell(image, kind)))
      : kinds.flatMap((_, kind) => images.map((image) => cell(image, kind))),
    columns: across ? kinds.length : images.length,
    column_labels: across ? kindLabels : imageLabels,
    row_labels: across ? imageLabels : kindLabels,
    legend,
  };
}

const words = (name: string) => name.split(/([\s_\-.]+)/);
const trim = (parts: string[]) => parts.join('').replace(/^[\s_\-.]+|[\s_\-.]+$/g, '');

/** How many words all names have in common, counted by `at` from one end. */
function commonWords(names: readonly string[][], most: number, at: (parts: string[], i: number) => string) {
  let count = 0;
  while (count < most && names.every((parts) => at(parts, count) === at(names[0], count))) count += 1;
  return count;
}

/** The beginning all names share, in whole words; '' when there is none. */
export function sharedStart(names: readonly string[]): string {
  const split = names.map(words);
  const shortest = Math.min(...split.map((parts) => parts.length));
  return trim(split[0]?.slice(0, commonWords(split, shortest, (parts, i) => parts[i])) ?? []);
}

/**
 * What tells these names apart: everything but the words all of them share at
 * the start and at the end. Whole words only, so "day10" and "day12" stay whole.
 */
export function distinctParts(names: readonly string[]): string[] {
  if (new Set(names).size < 2) return [...names];
  const split = names.map(words);
  const shortest = Math.min(...split.map((parts) => parts.length));
  const start = commonWords(split, shortest - 1, (parts, i) => parts[i]);
  const end = commonWords(split, shortest - start - 1, (parts, i) => parts[parts.length - 1 - i]);
  const trimmed = split.map((parts) => trim(parts.slice(start, parts.length - end)));
  // One name can be the shared part alone. Half a label is worse than a long one.
  return trimmed.every(Boolean) ? trimmed : [...names];
}

/** A round length near a fifth of the narrowest image, so that it fits in all. */
export function figureScalebarUm(
  images: readonly { width: number; pixel_size_x: number }[],
): number | null {
  const widths = images.map((image) => image.width * image.pixel_size_x);
  if (widths.length === 0 || !widths.every((width) => width > 0)) return null;
  return niceScaleLength(Math.min(...widths) * 0.25);
}
